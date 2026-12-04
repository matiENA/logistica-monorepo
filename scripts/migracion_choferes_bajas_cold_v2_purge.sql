-- ==============================================================================
-- MIGRACIÓN V2: PURGA (WIPE) CONTROLADA DE COLD STORAGE TRAS RESPALDO EN DRIVE
-- ==============================================================================
-- Complemento de scripts/migracion_choferes_bajas_cold.sql:
--   - Elimina de public.diagramas_cold y public.choferes_cold únicamente los
--     chofer_id cuyo snapshot JSON fue empaquetado, subido y verificado en
--     Google Drive (fileId + size > 0).
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_purgar_choferes_cold_por_ids(
    p_chofer_ids uuid[]
)
RETURNS TABLE(
    purged_diagramas integer,
    purged_choferes integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_diag_del integer := 0;
    v_ch_del integer := 0;
BEGIN
    IF p_chofer_ids IS NULL OR cardinality(p_chofer_ids) = 0 THEN
        RETURN QUERY SELECT 0, 0;
        RETURN;
    END IF;

    IF NOT pg_try_advisory_xact_lock(hashtext('public.fn_purgar_choferes_cold_por_ids')) THEN
        RETURN QUERY SELECT 0, 0;
        RETURN;
    END IF;

    WITH del_diag AS (
        DELETE FROM public.diagramas_cold
        WHERE chofer_id = ANY(p_chofer_ids)
        RETURNING id
    )
    SELECT count(*)::integer INTO v_diag_del FROM del_diag;

    WITH del_ch AS (
        DELETE FROM public.choferes_cold
        WHERE id = ANY(p_chofer_ids)
        RETURNING id
    )
    SELECT count(*)::integer INTO v_ch_del FROM del_ch;

    RETURN QUERY SELECT v_diag_del, v_ch_del;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_purgar_choferes_cold_por_ids(uuid[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.fn_purgar_choferes_cold_por_ids(uuid[]) TO authenticated, service_role;

COMMIT;
