-- ==============================================================================
-- MIGRACIÓN: COLD STORAGE PARA CHOFERES DADOS DE BAJA (public.choferes_cold + public.diagramas_cold)
-- ==============================================================================
-- Arquitectura /db-render-arch & /db-perf-review (Partición Física Hot / Cold):
--   - Hot  (G1/G2): public.choferes y public.diagramas (solo personal activo/vigente)
--   - Cold (G4):    public.choferes_cold y public.diagramas_cold
--                   0 vistas nuevas · 0 Realtime · 0 FKs hacia tablas calientes.
--                   Snapshot JSONB autosuficiente (documentación, observaciones,
--                   km_mensual, seguridad_vial, incidentes) para evitar pérdida por
--                   ON DELETE CASCADE al purgar de public.choferes.
-- ==============================================================================

BEGIN;

-- 1. Tabla física de Cold Storage para Choferes dados de baja
CREATE TABLE IF NOT EXISTS public.choferes_cold (
    id uuid PRIMARY KEY,
    nombre text NOT NULL,
    legajo text,
    estado_previo text,
    foto text,
    servicio_id uuid,
    actualizado_el timestamptz,
    -- Snapshots JSONB autosuficientes (0 JOINs, protegen datos ante ON DELETE CASCADE)
    documentacion_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    observaciones_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    km_mensual_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    seguridad_vial_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    seguridad_vial_incidentes_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    -- Metadatos Cold Storage
    motivo_baja text NOT NULL DEFAULT 'BAJA_DIAGRAMA',
    periodo_baja text NOT NULL, -- 'YYYY-MM' (ej. '2026-11')
    archived_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_choferes_cold_periodo_baja
    ON public.choferes_cold (periodo_baja, nombre);

CREATE INDEX IF NOT EXISTS idx_choferes_cold_archived_at
    ON public.choferes_cold (archived_at DESC);

-- 2. Tabla física de Cold Storage para Diagramas de choferes dados de baja
CREATE TABLE IF NOT EXISTS public.diagramas_cold (
    id uuid PRIMARY KEY,
    chofer_id uuid NOT NULL,
    chofer_nombre text NOT NULL DEFAULT '',
    diagrama_tipo text,
    mes_tab text NOT NULL,
    anio integer NOT NULL,
    mes_numero integer NOT NULL,
    dias jsonb NOT NULL DEFAULT '{}'::jsonb,
    tira_dias text,
    contabilizador jsonb NOT NULL DEFAULT '{}'::jsonb,
    actualizado_el timestamptz,
    periodo_baja text NOT NULL,
    archived_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_diagramas_cold_chofer_periodo
    ON public.diagramas_cold (chofer_id, anio DESC, mes_numero DESC);

CREATE INDEX IF NOT EXISTS idx_diagramas_cold_mes_tab
    ON public.diagramas_cold (mes_tab);

-- 3. Seguridad RLS y revocación de acceso a anon (G4 exclusivo backend/Studio)
ALTER TABLE public.choferes_cold ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diagramas_cold ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.choferes_cold FROM anon;
REVOKE ALL ON public.diagramas_cold FROM anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.choferes_cold TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.diagramas_cold TO authenticated, service_role;

DROP POLICY IF EXISTS pol_choferes_cold_backend ON public.choferes_cold;
CREATE POLICY pol_choferes_cold_backend
    ON public.choferes_cold
    FOR ALL
    TO authenticated, service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS pol_diagramas_cold_backend ON public.diagramas_cold;
CREATE POLICY pol_diagramas_cold_backend
    ON public.diagramas_cold
    FOR ALL
    TO authenticated, service_role
    USING (true)
    WITH CHECK (true);

-- 4. Función RPC transaccional ACID: archiva choferes dados de baja y sus diagramas
--    Salvaguardas:
--      - Advisory lock transaccional (Supavisor 6543 safe)
--      - Bloquea archivado si el chofer está 'circulando' o tiene movimientos activos
--      - Respalda snapshots JSONB antes de ejecutar DELETE FROM public.choferes
CREATE OR REPLACE FUNCTION public.fn_archivar_choferes_baja_cold(
    p_chofer_ids uuid[],
    p_motivo text DEFAULT 'BAJA_DIAGRAMA',
    p_periodo_baja text DEFAULT '2026-11'
)
RETURNS TABLE(
    archived_choferes integer,
    archived_diagramas integer,
    deleted_choferes integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_choferes_ins integer := 0;
    v_diagramas_ins integer := 0;
    v_choferes_del integer := 0;
    v_elegibles uuid[];
BEGIN
    IF NOT pg_try_advisory_xact_lock(hashtext('public.fn_archivar_choferes_baja_cold')) THEN
        RETURN QUERY SELECT 0, 0, 0;
        RETURN;
    END IF;

    -- Seleccionar únicamente choferes existentes, no circulando y sin movimientos activos
    SELECT COALESCE(array_agg(c.id), '{}'::uuid[])
      INTO v_elegibles
    FROM public.choferes c
    WHERE c.id = ANY(p_chofer_ids)
      AND COALESCE(c.estado, 'inactivo') <> 'circulando'
      AND c.unidad_id IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM public.movimientos m WHERE m.id_chofer = c.id
      );

    IF cardinality(v_elegibles) = 0 THEN
        RETURN QUERY SELECT 0, 0, 0;
        RETURN;
    END IF;

    -- Paso A: Archivar snapshot completo en public.choferes_cold
    WITH ins_ch AS (
        INSERT INTO public.choferes_cold (
            id, nombre, legajo, estado_previo, foto, servicio_id, actualizado_el,
            documentacion_snapshot, observaciones_snapshot, km_mensual_snapshot,
            seguridad_vial_snapshot, seguridad_vial_incidentes_snapshot,
            motivo_baja, periodo_baja, archived_at
        )
        SELECT
            c.id,
            c.nombre,
            c.legajo,
            c.estado,
            c.foto,
            c.servicio_id,
            c.actualizado_el,
            COALESCE((
                SELECT to_jsonb(cd)
                FROM public.chofer_documentacion cd
                WHERE cd.chofer_id = c.id
                LIMIT 1
            ), '{}'::jsonb),
            COALESCE((
                SELECT jsonb_agg(to_jsonb(co) ORDER BY co.fecha DESC NULLS LAST)
                FROM public.chofer_observaciones co
                WHERE co.chofer_id = c.id
            ), '[]'::jsonb),
            COALESCE((
                SELECT jsonb_agg(to_jsonb(km))
                FROM public.choferes_km_mensual km
                WHERE km.chofer_id = c.id
            ), '[]'::jsonb),
            COALESCE((
                SELECT jsonb_agg(to_jsonb(sv))
                FROM public.seguridad_vial sv
                WHERE sv.chofer_id = c.id
            ), '[]'::jsonb),
            COALESCE((
                SELECT jsonb_agg(to_jsonb(svi))
                FROM public.seguridad_vial_incidentes_ijl svi
                WHERE svi.chofer_id = c.id
            ), '[]'::jsonb),
            COALESCE(NULLIF(TRIM(p_motivo), ''), 'BAJA_DIAGRAMA'),
            COALESCE(NULLIF(TRIM(p_periodo_baja), ''), '2026-11'),
            now()
        FROM public.choferes c
        WHERE c.id = ANY(v_elegibles)
        ON CONFLICT (id) DO NOTHING
        RETURNING id
    )
    SELECT count(*)::integer INTO v_choferes_ins FROM ins_ch;

    -- Paso B: Archivar todos los diagramas mensuales del chofer en public.diagramas_cold
    WITH ins_diag AS (
        INSERT INTO public.diagramas_cold (
            id, chofer_id, chofer_nombre, diagrama_tipo, mes_tab, anio, mes_numero,
            dias, tira_dias, contabilizador, actualizado_el, periodo_baja, archived_at
        )
        SELECT
            d.id,
            d.chofer_id,
            COALESCE(c.nombre, ''),
            d.diagrama_tipo,
            d.mes_tab,
            d.anio,
            d.mes_numero,
            d.dias,
            d.tira_dias,
            d.contabilizador,
            d.actualizado_el,
            COALESCE(NULLIF(TRIM(p_periodo_baja), ''), '2026-11'),
            now()
        FROM public.diagramas d
        JOIN public.choferes c ON c.id = d.chofer_id
        WHERE d.chofer_id = ANY(v_elegibles)
        ON CONFLICT (id) DO NOTHING
        RETURNING id
    )
    SELECT count(*)::integer INTO v_diagramas_ins FROM ins_diag;

    -- Paso C: Eliminar de public.choferes (ON DELETE CASCADE limpia diagramas/docs/obs/km/sv calientes)
    WITH del_ch AS (
        DELETE FROM public.choferes c
        WHERE c.id = ANY(v_elegibles)
          AND EXISTS (SELECT 1 FROM public.choferes_cold cc WHERE cc.id = c.id)
        RETURNING c.id
    )
    SELECT count(*)::integer INTO v_choferes_del FROM del_ch;

    RETURN QUERY SELECT v_choferes_ins, v_diagramas_ins, v_choferes_del;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_archivar_choferes_baja_cold(uuid[], text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.fn_archivar_choferes_baja_cold(uuid[], text, text) TO authenticated, service_role;

-- 5. Ejecución para las 10 bajas confirmadas de Nov-26 (excluyendo falsos positivos)
SELECT * FROM public.fn_archivar_choferes_baja_cold(
    ARRAY[
        '68034f56-2436-449f-82ee-299f2339beb7'::uuid, -- ACOSTA CRISTHIAN GABRIEL
        '7f744e68-6340-44cc-bf37-cc977793177f'::uuid, -- ALFARO OSCAR ERNESTO
        'fdf104c3-ccb7-4a67-9021-04a8ad559e3c'::uuid, -- ATENCIO JUAN JOSE
        '5b01d811-f246-41ab-bf51-7b13c62ae9b9'::uuid, -- CALDERON MATIAS EMANUEL
        '5743a0bc-3fef-4b72-9683-7b1024972ec9'::uuid, -- LOPEZ FERNANDO DAVID
        '865c6326-926f-4b56-befc-25b97c602079'::uuid, -- MOLINA HECTOR ISAIAS
        '261cbe63-789c-476e-8637-b7f768e4f3da'::uuid, -- ROBERT NESTOR JAVIER
        '9bf43bb0-1a3d-485e-88ae-7a71adc5561d'::uuid, -- RODRIGUEZ EMILIO
        'c9147115-bae3-4629-95d1-bed689abbf3d'::uuid, -- SPESSOT ESTEBAN DARIO MARIO
        '7656fe65-4300-42da-9b40-73eb788f4d5a'::uuid  -- VERA MARCOS ALEXIS
    ],
    'BAJA_DIAGRAMA_NOV26',
    '2026-11'
);

COMMIT;
