-- ==============================================================================
-- MIGRACIÓN FASE 2: COLD STORAGE DE TERMINADOS (base.circuitos_cold)
-- ==============================================================================
-- Arquitectura /db-render-arch (Partición Física Hot / Cold):
--   - Hot  (G1): base.circuitos / base.ubicacion / base.circuitos_intervenciones / base.procesos_notas
--                Mantiene circuitos abiertos + terminados vigentes (archived_at IS NULL) +
--                ventana caliente de retención (default 7 días) para métricas semanales de /seguimiento.
--   - Cold (G4): base.circuitos_cold (1 fila desnormalizada por circuito cerrado y purgado)
--                0 vistas nuevas · 0 Realtime · 0 FKs hacia tablas calientes.
--                Incluye snapshots JSONB limpios de UUIDs (/db-clean-views) y periodo_mes ('YYYY-MM')
--                para consultas C2 On-Demand (trayectoria / histórico) y futura exportación mensual JSON.
-- ==============================================================================

BEGIN;

-- 1. Tabla física de Cold Storage en schema base
CREATE TABLE IF NOT EXISTS base.circuitos_cold (
    id uuid PRIMARY KEY,
    parent_circuito_id uuid,
    unidad_id uuid,
    n_ute text NOT NULL DEFAULT '',
    tractor_id uuid,
    tractor_patente text NOT NULL DEFAULT '',
    tractor_n text,
    semi_id uuid,
    semi_patente text NOT NULL DEFAULT '',
    semi_n text,
    modalidad_tracking text NOT NULL DEFAULT 'CONJUNTO',
    desenganchado boolean NOT NULL DEFAULT false,
    ingreso_at timestamptz NOT NULL,
    desunion_at timestamptz,
    reenganche_at timestamptz,
    egreso_at timestamptz NOT NULL,
    salida_terminados_at timestamptz,
    cierre_motivo text,
    alta_actor_nombre text NOT NULL DEFAULT '',
    baja_coord_nombre text NOT NULL DEFAULT '',
    -- Snapshots JSONB autosuficientes y limpios de UUIDs internos (0 JOINs en C2)
    ubicaciones_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    intervenciones_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    notas_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    -- Metadatos Cold Storage
    periodo_mes text NOT NULL, -- 'YYYY-MM' en America/Argentina/Buenos_Aires
    cold_archived_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Índices B-Tree para consultas On-Demand C2 (trayectoria, histórico mensual y auditoría)
CREATE INDEX IF NOT EXISTS idx_base_circuitos_cold_periodo_egreso
    ON base.circuitos_cold (periodo_mes, egreso_at DESC);

CREATE INDEX IF NOT EXISTS idx_base_circuitos_cold_tractor_egreso
    ON base.circuitos_cold (tractor_id, egreso_at DESC)
    WHERE tractor_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_base_circuitos_cold_semi_egreso
    ON base.circuitos_cold (semi_id, egreso_at DESC)
    WHERE semi_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_base_circuitos_cold_archived_at
    ON base.circuitos_cold (cold_archived_at DESC);

-- 3. Seguridad RLS y revocación de acceso a anon
ALTER TABLE base.circuitos_cold ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON base.circuitos_cold FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON base.circuitos_cold TO authenticated, service_role;

DROP POLICY IF EXISTS pol_base_circuitos_cold_backend ON base.circuitos_cold;
CREATE POLICY pol_base_circuitos_cold_backend
    ON base.circuitos_cold
    FOR ALL
    TO authenticated, service_role
    USING (true)
    WITH CHECK (true);

-- 4. Función RPC transaccional ACID: archiva circuitos terminados hacia base.circuitos_cold
--    y purga sus filas dependientes en las tablas calientes manteniendo los índices livianos.
CREATE OR REPLACE FUNCTION base.fn_archivar_terminados_cold(
    p_retencion_archivados interval DEFAULT '7 days'::interval,
    p_retencion_colgados interval DEFAULT '14 days'::interval
)
RETURNS TABLE(
    archived_circuitos integer,
    archived_ubicaciones integer,
    archived_intervenciones integer,
    archived_notas integer,
    retired_from_terminados integer,
    oldest_egreso_at timestamptz,
    newest_egreso_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'base', 'public'
AS $function$
DECLARE
    v_circ_count integer := 0;
    v_ubic_count integer := 0;
    v_interv_count integer := 0;
    v_notas_count integer := 0;
    v_retired_count integer := 0;
    v_oldest timestamptz := NULL;
    v_newest timestamptz := NULL;
    v_now timestamptz := now();
BEGIN
    -- Lock transaccional (Supavisor 6543 safe, 0 WAL)
    IF NOT pg_try_advisory_xact_lock(hashtext('base.fn_archivar_terminados_cold')) THEN
        RETURN QUERY SELECT 0, 0, 0, 0, 0, NULL::timestamptz, NULL::timestamptz;
        RETURN;
    END IF;

    -- 1. Seleccionar candidatos elegibles:
    --    a) Ya retirados de TERMINADOS (archived_at IS NOT NULL) fuera de ventana caliente (default 7d)
    --    b) Olvidados en TERMINADOS (archived_at IS NULL) fuera de ventana máxima (default 14d)
    --    Protección FK parent_circuito_id (ON DELETE RESTRICT): excluir padres si algún hijo no es elegible.
    CREATE TEMP TABLE _cold_candidates ON COMMIT DROP AS
    WITH raw_eligible AS (
        SELECT c.id, c.parent_circuito_id, c.egreso_at, c.archived_at
        FROM base.circuitos c
        WHERE c.egreso_at IS NOT NULL
          AND (
              (c.archived_at IS NOT NULL AND c.egreso_at <= v_now - p_retencion_archivados)
              OR (c.archived_at IS NULL AND c.egreso_at <= v_now - p_retencion_colgados)
          )
    )
    SELECT r.id, r.parent_circuito_id, r.egreso_at, r.archived_at
    FROM raw_eligible r
    WHERE NOT EXISTS (
        SELECT 1
        FROM base.circuitos ch
        WHERE ch.parent_circuito_id = r.id
          AND ch.id NOT IN (SELECT id FROM raw_eligible)
    );

    SELECT
        COUNT(*)::integer,
        COUNT(*) FILTER (WHERE archived_at IS NULL)::integer,
        MIN(egreso_at),
        MAX(egreso_at)
    INTO v_circ_count, v_retired_count, v_oldest, v_newest
    FROM _cold_candidates;

    IF v_circ_count = 0 THEN
        RETURN QUERY SELECT 0, 0, 0, 0, 0, NULL::timestamptz, NULL::timestamptz;
        RETURN;
    END IF;

    -- 2. Insertar snapshot autosuficiente en base.circuitos_cold (idempotente)
    INSERT INTO base.circuitos_cold (
        id,
        parent_circuito_id,
        unidad_id,
        n_ute,
        tractor_id,
        tractor_patente,
        tractor_n,
        semi_id,
        semi_patente,
        semi_n,
        modalidad_tracking,
        desenganchado,
        ingreso_at,
        desunion_at,
        reenganche_at,
        egreso_at,
        salida_terminados_at,
        cierre_motivo,
        alta_actor_nombre,
        baja_coord_nombre,
        ubicaciones_snapshot,
        intervenciones_snapshot,
        notas_snapshot,
        periodo_mes,
        cold_archived_at
    )
    SELECT
        c.id,
        c.parent_circuito_id,
        u_match.id AS unidad_id,
        COALESCE(u_match.n_ute, '') AS n_ute,
        c.tractor_id,
        COALESCE(tr.dominio, '') AS tractor_patente,
        c.tractor_n,
        c.semi_id,
        COALESCE(se.dominio, '') AS semi_patente,
        c.semi_n,
        CASE
            WHEN c.tractor_id IS NOT NULL AND c.semi_id IS NOT NULL THEN 'CONJUNTO'
            WHEN c.tractor_id IS NOT NULL THEN 'SOLO_TRACTOR'
            ELSE 'SOLO_SEMI'
        END AS modalidad_tracking,
        COALESCE(c.desenganchado, false),
        c.ingreso_at,
        c.desunion_at,
        c.reenganche_at,
        c.egreso_at,
        COALESCE(c.archived_at, v_now) AS salida_terminados_at,
        c.cierre_motivo,
        COALESCE(uc_alta.nombre_usuario, ut_alta.nombre_usuario, '') AS alta_actor_nombre,
        COALESCE(uc_baja.nombre_usuario, '') AS baja_coord_nombre,
        COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'alcance', COALESCE(ub.alcance, 'CONJUNTO'),
                    'zona', COALESCE(z.zone_name, ''),
                    'box', COALESCE(b.box_name, ''),
                    'estacionamiento', COALESCE(est.nombre, ''),
                    'estado', ub.estado,
                    'llegada_at', ub.llegada_zona_at,
                    'inicio_at', ub.ingreso_box_at,
                    'salida_at', ub.salida_at,
                    'entregado_at', ub.entregado_at,
                    'entregado_por', COALESCE(ut_ent.nombre_usuario, ''),
                    'entregado_destino_zona', COALESCE(z_ent.zone_name, ''),
                    'anulado_at', ub.anulado_at,
                    'anulado_origen', ub.anulado_origen,
                    'operarios', COALESCE((
                        SELECT jsonb_agg(ut_op.nombre_usuario ORDER BY ut_op.nombre_usuario)
                        FROM base.usuarios_taller ut_op
                        WHERE ut_op.id = ANY(COALESCE(ub.usuarios_ids, '{}'::uuid[]))
                    ), '[]'::jsonb)
                )
                ORDER BY ub.llegada_zona_at ASC, ub.id ASC
            )
            FROM base.ubicacion ub
            LEFT JOIN base.zones z ON z.id = ub.zone_id
            LEFT JOIN base.boxes b ON b.id = ub.box_id
            LEFT JOIN base.estacionamientos est ON est.id = ub.estacionamiento_id
            LEFT JOIN base.usuarios_taller ut_ent ON ut_ent.id = ub.entregado_por_id
            LEFT JOIN base.zones z_ent ON z_ent.id = ub.entregado_destino_zone_id
            WHERE ub.circuito_id = c.id
        ), '[]'::jsonb) AS ubicaciones_snapshot,
        COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'alcance', COALESCE(ci.alcance, 'CONJUNTO'),
                    'zona', COALESCE(z_ci.zone_name, ''),
                    'encargado', COALESCE(ut_enc.nombre_usuario, ''),
                    'orden', ci.orden,
                    'asignado_at', ci.asignado_at,
                    'empezo_at', ci.empezo_at,
                    'termino_at', ci.termino_at,
                    'completado_por', COALESCE(ut_comp.nombre_usuario, ''),
                    'anulado_at', ci.anulado_at
                )
                ORDER BY ci.orden ASC NULLS LAST, ci.asignado_at ASC, ci.id ASC
            )
            FROM base.circuitos_intervenciones ci
            LEFT JOIN base.zones z_ci ON z_ci.id = ci.zone_id
            LEFT JOIN base.usuarios_taller ut_enc ON ut_enc.id = ci.encargado_id
            LEFT JOIN base.usuarios_taller ut_comp ON ut_comp.id = ci.completado_por_id
            WHERE ci.circuito_id = c.id
        ), '[]'::jsonb) AS intervenciones_snapshot,
        COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'alcance', COALESCE(pn.alcance, 'CONJUNTO'),
                    'en_desunion', COALESCE(pn.en_desunion, false),
                    'autor', COALESCE(uc_n.nombre_usuario, ut_n.nombre_usuario, ''),
                    'location', COALESCE(pn.location, 'Coordinación'),
                    'texto', pn.texto,
                    'created_at', pn.created_at,
                    'edited_at', pn.edited_at
                )
                ORDER BY pn.created_at ASC, pn.id ASC
            )
            FROM base.procesos_notas pn
            LEFT JOIN base.user_coordinacion uc_n ON uc_n.id = pn.usuario_id
            LEFT JOIN base.usuarios_taller ut_n ON ut_n.id = pn.usuario_id
            WHERE pn.circuito_id = c.id
        ), '[]'::jsonb) AS notas_snapshot,
        to_char(c.egreso_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM') AS periodo_mes,
        v_now AS cold_archived_at
    FROM base.circuitos c
    INNER JOIN _cold_candidates cand ON cand.id = c.id
    LEFT JOIN base.tractores tr ON tr.id = c.tractor_id
    LEFT JOIN base.semis se ON se.id = c.semi_id
    LEFT JOIN base.user_coordinacion uc_alta ON uc_alta.id = c.alta_coord_id
    LEFT JOIN base.usuarios_taller ut_alta ON ut_alta.id = c.alta_encargado_id
    LEFT JOIN base.user_coordinacion uc_baja ON uc_baja.id = c.baja_coord_id
    LEFT JOIN LATERAL (
        SELECT u.id, u.n_ute
        FROM base.unidades u
        WHERE (c.tractor_id IS NOT NULL AND u.tractor_id = c.tractor_id)
           OR (c.semi_id IS NOT NULL AND u.semi_id = c.semi_id)
        ORDER BY
            (c.tractor_id IS NOT NULL AND u.tractor_id = c.tractor_id AND c.semi_id IS NOT NULL AND u.semi_id = c.semi_id) DESC,
            (c.tractor_id IS NOT NULL AND u.tractor_id = c.tractor_id) DESC
        LIMIT 1
    ) u_match ON true
    ON CONFLICT (id) DO NOTHING;

    -- 3. Purgar atómicamente tablas calientes (hijos antes que padres para respetar FKs)
    DELETE FROM base.procesos_notas pn
    WHERE pn.circuito_id IN (SELECT id FROM _cold_candidates);
    GET DIAGNOSTICS v_notas_count = ROW_COUNT;

    DELETE FROM base.circuitos_intervenciones ci
    WHERE ci.circuito_id IN (SELECT id FROM _cold_candidates);
    GET DIAGNOSTICS v_interv_count = ROW_COUNT;

    DELETE FROM base.ubicacion ub
    WHERE ub.circuito_id IN (SELECT id FROM _cold_candidates);
    GET DIAGNOSTICS v_ubic_count = ROW_COUNT;

    -- Borrar primero circuitos hijos (parent_circuito_id IS NOT NULL) y luego padres
    DELETE FROM base.circuitos c
    WHERE c.id IN (SELECT id FROM _cold_candidates WHERE parent_circuito_id IS NOT NULL);

    DELETE FROM base.circuitos c
    WHERE c.id IN (SELECT id FROM _cold_candidates WHERE parent_circuito_id IS NULL);

    RETURN QUERY SELECT
        v_circ_count,
        v_ubic_count,
        v_interv_count,
        v_notas_count,
        v_retired_count,
        v_oldest,
        v_newest;
END;
$function$;

COMMIT;
