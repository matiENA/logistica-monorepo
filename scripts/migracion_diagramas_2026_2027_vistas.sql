-- ==============================================================================
-- 🛠️ MIGRACIÓN MULTI-AÑO (2026 + 2027): Diagramas, Vistas y RPC Calendario EOR
-- 1. Asegura índices únicos y compuestos en public.diagramas para UPSERT multi-año.
-- 2. Remedia public.view_diagrama_mensual conservando sus 12 columnas base y
--    agregando diagrama_id, legajo, tractor, n_ute, km_mes_total, cant_viajes_mes.
-- 3. Endurece view_calendario_diagrama_km, view_calendario_diagrama_km_2m,
--    view_calendario_diagrama_km_12m y fn_calendario_diagrama_km para unir por
--    (chofer_id, anio, mes_numero) y filtrar tabs sin sensibilidad a mayúsculas.
-- ==============================================================================

BEGIN;

-- 1. Índices canónicos en public.diagramas
CREATE UNIQUE INDEX IF NOT EXISTS uq_diagramas_chofer_mes
    ON public.diagramas USING btree (chofer_id, anio, mes_numero);

CREATE INDEX IF NOT EXISTS idx_diagramas_anio_mes
    ON public.diagramas USING btree (anio, mes_numero);

-- 2. Remediación de public.view_diagrama_mensual (conservar orden de las 12 primeras columnas)
CREATE OR REPLACE VIEW public.view_diagrama_mensual WITH (security_invoker = true) AS
SELECT
    d.id AS registro_id,
    d.mes_tab,
    d.anio,
    d.mes_numero,
    sc.denominacion AS servicio,
    d.diagrama_tipo,
    d.chofer_id,
    c.nombre AS chofer_nombre,
    d.tira_dias,
    d.dias,
    d.contabilizador,
    d.actualizado_el,
    d.id AS diagrama_id,
    c.legajo,
    COALESCE(t.patente, ''::text) AS tractor,
    COALESCE(u.n_ute, ''::text) AS n_ute,
    COALESCE(ck.km_mes_total, 0::numeric) AS km_mes_total,
    COALESCE(ck.cant_viajes, 0) AS cant_viajes_mes
FROM public.diagramas d
JOIN public.choferes c ON d.chofer_id = c.id
LEFT JOIN public.servicios_choferes sc ON c.servicio_id = sc.id
LEFT JOIN public.unidades u ON c.unidad_id = u.id
LEFT JOIN public.tractores t ON u.tractor_id = t.id
LEFT JOIN public.choferes_km_mensual ck
    ON ck.chofer_id = d.chofer_id
   AND ck.anio = d.anio
   AND ck.mes_numero = d.mes_numero;

-- 3. Vistas de Calendario Diagrama + KMs (JOIN por clave compuesta anio + mes_numero)
CREATE OR REPLACE VIEW public.view_calendario_diagrama_km WITH (security_invoker = true) AS
SELECT
    COALESCE(d.id, gen_random_uuid()) AS diagrama_id,
    COALESCE(d.chofer_id, ck.chofer_id) AS chofer_id,
    COALESCE(d.mes_tab, ck.mes_tab) AS mes_tab,
    COALESCE(d.anio, ck.anio) AS anio,
    COALESCE(d.mes_numero, ck.mes_numero) AS mes_numero,
    COALESCE(d.tira_dias, ''::text) AS tira_dias,
    COALESCE(d.contabilizador, '{}'::jsonb) AS contabilizador,
    COALESCE(ck.km_mes_total, 0::numeric) AS km_mes_total,
    COALESCE(ck.cant_viajes, 0) AS cant_viajes_mes,
    COALESCE(ck.dias_km, '{}'::jsonb) AS dias_km,
    sv.icm,
    sv.isp,
    COALESCE(sv.cant_infracciones, 0) AS cant_infracciones,
    COALESCE(sv.tiempo_conduccion_horas, 0::numeric) AS tiempo_conduccion_horas
FROM public.diagramas d
FULL JOIN public.choferes_km_mensual ck
    ON ck.chofer_id = d.chofer_id
   AND ck.anio = d.anio
   AND ck.mes_numero = d.mes_numero
LEFT JOIN public.seguridad_vial sv
    ON sv.chofer_id = COALESCE(d.chofer_id, ck.chofer_id)
   AND sv.anio = COALESCE(d.anio, ck.anio)
   AND sv.mes_numero = COALESCE(d.mes_numero, ck.mes_numero);

CREATE OR REPLACE VIEW public.view_calendario_diagrama_km_2m WITH (security_invoker = true) AS
SELECT
    COALESCE(d.id, gen_random_uuid()) AS diagrama_id,
    COALESCE(d.chofer_id, ck.chofer_id) AS chofer_id,
    COALESCE(d.mes_tab, ck.mes_tab) AS mes_tab,
    COALESCE(d.anio, ck.anio) AS anio,
    COALESCE(d.mes_numero, ck.mes_numero) AS mes_numero,
    COALESCE(d.tira_dias, ''::text) AS tira_dias,
    COALESCE(d.contabilizador, '{}'::jsonb) AS contabilizador,
    COALESCE(ck.km_mes_total, 0::numeric) AS km_mes_total,
    COALESCE(ck.cant_viajes, 0) AS cant_viajes_mes,
    COALESCE(ck.dias_km, '{}'::jsonb) AS dias_km,
    sv.icm,
    sv.isp,
    COALESCE(sv.cant_infracciones, 0) AS cant_infracciones,
    COALESCE(sv.tiempo_conduccion_horas, 0::numeric) AS tiempo_conduccion_horas
FROM public.diagramas d
FULL JOIN public.choferes_km_mensual ck
    ON ck.chofer_id = d.chofer_id
   AND ck.anio = d.anio
   AND ck.mes_numero = d.mes_numero
LEFT JOIN public.seguridad_vial sv
    ON sv.chofer_id = COALESCE(d.chofer_id, ck.chofer_id)
   AND sv.anio = COALESCE(d.anio, ck.anio)
   AND sv.mes_numero = COALESCE(d.mes_numero, ck.mes_numero)
WHERE make_date(COALESCE(d.anio, ck.anio), COALESCE(d.mes_numero, ck.mes_numero), 1)
      BETWEEN date_trunc('month', (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date - interval '1 month')
          AND date_trunc('month', (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date + interval '1 month');

CREATE OR REPLACE VIEW public.view_calendario_diagrama_km_12m WITH (security_invoker = true) AS
SELECT
    COALESCE(d.id, gen_random_uuid()) AS diagrama_id,
    COALESCE(d.chofer_id, ck.chofer_id) AS chofer_id,
    COALESCE(d.mes_tab, ck.mes_tab) AS mes_tab,
    COALESCE(d.anio, ck.anio) AS anio,
    COALESCE(d.mes_numero, ck.mes_numero) AS mes_numero,
    COALESCE(d.tira_dias, ''::text) AS tira_dias,
    COALESCE(d.contabilizador, '{}'::jsonb) AS contabilizador,
    COALESCE(ck.km_mes_total, 0::numeric) AS km_mes_total,
    COALESCE(ck.cant_viajes, 0) AS cant_viajes_mes,
    COALESCE(ck.dias_km, '{}'::jsonb) AS dias_km,
    sv.icm,
    sv.isp,
    COALESCE(sv.cant_infracciones, 0) AS cant_infracciones,
    COALESCE(sv.tiempo_conduccion_horas, 0::numeric) AS tiempo_conduccion_horas
FROM public.diagramas d
FULL JOIN public.choferes_km_mensual ck
    ON ck.chofer_id = d.chofer_id
   AND ck.anio = d.anio
   AND ck.mes_numero = d.mes_numero
LEFT JOIN public.seguridad_vial sv
    ON sv.chofer_id = COALESCE(d.chofer_id, ck.chofer_id)
   AND sv.anio = COALESCE(d.anio, ck.anio)
   AND sv.mes_numero = COALESCE(d.mes_numero, ck.mes_numero)
WHERE COALESCE(d.anio, ck.anio) = EXTRACT(year FROM (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date)::integer;

-- 4. RPC fn_calendario_diagrama_km (cruce multi-año por anio+mes_numero e insensitive a mayúsculas en tabs)
CREATE OR REPLACE FUNCTION public.fn_calendario_diagrama_km(
    p_chofer_id uuid,
    p_tabs text[] DEFAULT NULL::text[],
    p_anio integer DEFAULT NULL::integer
)
RETURNS TABLE(
    diagrama_id uuid,
    chofer_id uuid,
    mes_tab text,
    anio integer,
    mes_numero integer,
    tira_dias text,
    contabilizador jsonb,
    km_mes_total numeric,
    cant_viajes_mes integer,
    dias_km jsonb,
    icm numeric,
    isp numeric,
    cant_infracciones integer,
    tiempo_conduccion_horas numeric
)
LANGUAGE sql
STABLE PARALLEL SAFE
AS $function$
  SELECT
    COALESCE(d.id, gen_random_uuid()) AS diagrama_id,
    COALESCE(d.chofer_id, ck.chofer_id) AS chofer_id,
    COALESCE(d.mes_tab, ck.mes_tab) AS mes_tab,
    COALESCE(d.anio, ck.anio) AS anio,
    COALESCE(d.mes_numero, ck.mes_numero) AS mes_numero,
    COALESCE(d.tira_dias, ''::text) AS tira_dias,
    COALESCE(d.contabilizador, '{}'::jsonb) AS contabilizador,
    COALESCE(ck.km_mes_total, 0::numeric) AS km_mes_total,
    COALESCE(ck.cant_viajes, 0) AS cant_viajes_mes,
    COALESCE(ck.dias_km, '{}'::jsonb) AS dias_km,
    sv.icm,
    sv.isp,
    COALESCE(sv.cant_infracciones, 0) AS cant_infracciones,
    COALESCE(sv.tiempo_conduccion_horas, 0::numeric) AS tiempo_conduccion_horas
  FROM (
    SELECT id, chofer_id, mes_tab, anio, mes_numero, tira_dias, contabilizador
    FROM public.diagramas
    WHERE chofer_id = p_chofer_id
      AND (p_tabs IS NULL OR UPPER(mes_tab) = ANY(SELECT UPPER(x) FROM unnest(p_tabs) x))
      AND (p_anio IS NULL OR anio = p_anio)
  ) d
  FULL JOIN (
    SELECT chofer_id, mes_tab, anio, mes_numero, km_mes_total, cant_viajes, dias_km
    FROM public.choferes_km_mensual
    WHERE chofer_id = p_chofer_id
      AND (p_tabs IS NULL OR UPPER(mes_tab) = ANY(SELECT UPPER(x) FROM unnest(p_tabs) x))
      AND (p_anio IS NULL OR anio = p_anio)
  ) ck
    ON ck.anio = d.anio
   AND ck.mes_numero = d.mes_numero
  LEFT JOIN public.seguridad_vial sv
    ON sv.chofer_id = p_chofer_id
   AND sv.anio = COALESCE(d.anio, ck.anio)
   AND sv.mes_numero = COALESCE(d.mes_numero, ck.mes_numero);
$function$;

GRANT SELECT ON public.view_diagrama_mensual TO anon, authenticated, service_role, postgres;
GRANT SELECT ON public.view_calendario_diagrama_km TO anon, authenticated, service_role, postgres;
GRANT SELECT ON public.view_calendario_diagrama_km_2m TO anon, authenticated, service_role, postgres;
GRANT SELECT ON public.view_calendario_diagrama_km_12m TO anon, authenticated, service_role, postgres;
GRANT EXECUTE ON FUNCTION public.fn_calendario_diagrama_km(uuid, text[], integer) TO anon, authenticated, service_role, postgres;

COMMIT;
