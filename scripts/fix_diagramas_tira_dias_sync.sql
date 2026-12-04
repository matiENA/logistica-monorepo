-- ==============================================================================
-- 🛠️ REMEDIACIÓN: Sincronización bidireccional tira_dias <-> dias (JSONB)
-- Evita que Diagrama KMS (tira_dias) y Vista Diaria (dias JSONB) diverjan.
-- ==============================================================================

BEGIN;

-- 1. Función trigger para mantener tira_dias y dias JSONB siempre sincronizados
CREATE OR REPLACE FUNCTION public.fn_trg_sync_tira_y_dias()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
    v_days_in_month INT;
    v_arr TEXT[];
    v_dias_map JSONB := '{}'::jsonb;
    v_tira TEXT := '';
    v_iso TEXT;
    v_val TEXT;
    i INT;
BEGIN
    IF NEW.anio IS NULL OR NEW.mes_numero IS NULL OR NEW.mes_numero < 1 OR NEW.mes_numero > 12 THEN
        RETURN NEW;
    END IF;

    v_days_in_month := EXTRACT(DAY FROM (make_date(NEW.anio, NEW.mes_numero, 1) + INTERVAL '1 month - 1 day'))::int;

    -- Caso A: Se insertó o modificó tira_dias sin modificar dias JSONB
    IF (NEW.tira_dias IS NOT NULL AND length(trim(NEW.tira_dias)) > 0) AND (
        (TG_OP = 'INSERT' AND (NEW.dias IS NULL OR NEW.dias = '{}'::jsonb))
        OR (TG_OP = 'UPDATE' AND NEW.tira_dias IS DISTINCT FROM OLD.tira_dias AND NEW.dias IS NOT DISTINCT FROM OLD.dias)
    ) THEN
        v_arr := string_to_array(NEW.tira_dias, ',');
        FOR i IN 1..v_days_in_month LOOP
            v_iso := to_char(make_date(NEW.anio, NEW.mes_numero, i), 'YYYY-MM-DD');
            v_val := COALESCE(NULLIF(trim(v_arr[i]), ''), '-');
            v_dias_map := jsonb_set(v_dias_map, ARRAY[v_iso], to_jsonb(v_val), true);
        END LOOP;
        NEW.dias := v_dias_map;
        RETURN NEW;
    END IF;

    -- Caso B: Se insertó o modificó dias JSONB sin modificar tira_dias
    IF (NEW.dias IS NOT NULL AND NEW.dias <> '{}'::jsonb) AND (
        (TG_OP = 'INSERT' AND (NEW.tira_dias IS NULL OR trim(NEW.tira_dias) = ''))
        OR (TG_OP = 'UPDATE' AND NEW.dias IS DISTINCT FROM OLD.dias AND NEW.tira_dias IS NOT DISTINCT FROM OLD.tira_dias)
    ) THEN
        FOR i IN 1..v_days_in_month LOOP
            v_iso := to_char(make_date(NEW.anio, NEW.mes_numero, i), 'YYYY-MM-DD');
            v_val := COALESCE(NULLIF(trim(NEW.dias ->> v_iso), ''), '-');
            v_tira := CASE WHEN i = 1 THEN v_val ELSE v_tira || ',' || v_val END;
        END LOOP;
        NEW.tira_dias := v_tira;
        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_00_sync_tira_y_dias ON public.diagramas;
CREATE TRIGGER trg_00_sync_tira_y_dias
    BEFORE INSERT OR UPDATE ON public.diagramas
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_trg_sync_tira_y_dias();

-- 2. Backfill idempotente: completar dias JSONB desde tira_dias donde dias tenga '-' o NULL
UPDATE public.diagramas d
SET dias = (
    SELECT jsonb_object_agg(
        to_char(make_date(d.anio, d.mes_numero, gs.day_num), 'YYYY-MM-DD'),
        CASE
            WHEN COALESCE(NULLIF(trim(d.dias ->> to_char(make_date(d.anio, d.mes_numero, gs.day_num), 'YYYY-MM-DD')), ''), '-') = '-'
                 AND COALESCE(NULLIF(trim((string_to_array(d.tira_dias, ','))[gs.day_num]), ''), '-') <> '-'
            THEN trim((string_to_array(d.tira_dias, ','))[gs.day_num])
            ELSE COALESCE(NULLIF(trim(d.dias ->> to_char(make_date(d.anio, d.mes_numero, gs.day_num), 'YYYY-MM-DD')), ''), '-')
        END
    )
    FROM generate_series(
        1,
        EXTRACT(DAY FROM (make_date(d.anio, d.mes_numero, 1) + INTERVAL '1 month - 1 day'))::int
    ) AS gs(day_num)
)
WHERE d.tira_dias IS NOT NULL
  AND length(trim(d.tira_dias)) > 0
  AND d.anio = 2026
  AND EXISTS (
      SELECT 1
      FROM generate_series(
          1,
          EXTRACT(DAY FROM (make_date(d.anio, d.mes_numero, 1) + INTERVAL '1 month - 1 day'))::int
      ) AS gs(day_num)
      WHERE COALESCE(NULLIF(trim(d.dias ->> to_char(make_date(d.anio, d.mes_numero, gs.day_num), 'YYYY-MM-DD')), ''), '-') = '-'
        AND COALESCE(NULLIF(trim((string_to_array(d.tira_dias, ','))[gs.day_num]), ''), '-') <> '-'
  );

COMMIT;
