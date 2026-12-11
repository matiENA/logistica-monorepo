-- ==============================================================================
-- 🛠️ REMEDIACIÓN INTEGRAL: Vistas SQL, Permisos Seguridad Vial y Auth Bcrypt
-- Proyectos: EOR | DASH | BACKEND MAESTRO (diaria-operativas)
--
-- Objetivos:
--   1. Otorgar GRANT SELECT sobre public.seguridad_vial (y tablas base de vistas)
--      a 'anon' y 'authenticated' para que view_calendario_diagrama_km,
--      view_calendario_diagrama_km_2m y view_calendario_diagrama_km_12m
--      (security_invoker = true) funcionen sin error 42501.
--   2. Asegurar GRANT EXECUTE en RPCs operativas (fn_calendario_diagrama_km,
--      fn_km_por_fecha, fn_personal_retorno, fn_asignar_unidad_chofer,
--      fn_desunir_unidad_chofer, fn_auth_login).
--   3. Habilitar pgcrypto y migrar contraseñas planas en public.usuarios_auth y
--      public.dash a bcrypt ($2a$/$2b$) sin invalidar credenciales existentes.
--   4. Actualizar public.fn_auth_login con validación bcrypt + auto-migración.
--   5. Preservar intactos los triggers trg_sync_diagramas y trg_sync_documentacion
--      hacia public.eor_sync_queue (sincronización bidireccional Sheets <-> SB).
-- ==============================================================================

BEGIN;

-- 1. Asegurar extensión pgcrypto (compatible con esquema 'extensions' de Supabase o 'public')
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. Permisos SELECT sobre tablas operativas requeridas por Vistas con security_invoker = true
DO $$
DECLARE
  t text;
  operational_tables text[] := ARRAY[
    'seguridad_vial',
    'seguridad_vial_incidentes_ijl',
    'diagramas',
    'choferes_km_mensual',
    'cisternas_km',
    'choferes',
    'chofer_documentacion',
    'chofer_observaciones',
    'movimientos',
    'novedades',
    'unidades',
    'tractores',
    'semis',
    'servicios_choferes',
    'servicios_unidades',
    'terminales',
    'tipos_novedad'
  ];
BEGIN
  FOREACH t IN ARRAY operational_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO anon, authenticated, service_role', t);
    END IF;
  END LOOP;
END $$;

-- 3. Permisos SELECT sobre todas las Vistas de lectura compartidas (EOR + DASH)
DO $$
DECLARE
  v text;
  read_views text[] := ARRAY[
    'view_calendario_diagrama_km',
    'view_calendario_diagrama_km_2m',
    'view_calendario_diagrama_km_12m',
    'view_individual_chofer',
    'view_diaria_operativa',
    'view_flota_operativa',
    'view_movimientos',
    'view_cards_diarias',
    'view_dash_novedades',
    'view_dash_flota',
    'view_dashboard_kpis',
    'view_diagrama_mensual',
    'view_personal_retorno'
  ];
BEGIN
  FOREACH v IN ARRAY read_views LOOP
    IF to_regclass(format('public.%I', v)) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO anon, authenticated, service_role', v);
    END IF;
  END LOOP;
END $$;

-- 4. Asegurar política RLS de lectura en seguridad_vial y seguridad_vial_incidentes_ijl
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['seguridad_vial', 'seguridad_vial_incidentes_ijl'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS pol_read_operational ON public.%I', t);
      EXECUTE format(
        'CREATE POLICY pol_read_operational ON public.%I FOR SELECT TO anon, authenticated, service_role USING (true)',
        t
      );
    END IF;
  END LOOP;
END $$;

-- 5. Asegurar GRANT EXECUTE dinámico sobre todas las sobrecargas de RPCs operativas
DO $$
DECLARE
  fn_reg regprocedure;
BEGIN
  FOR fn_reg IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'fn_calendario_diagrama_km',
        'fn_km_por_fecha',
        'fn_personal_retorno',
        'fn_asignar_unidad_chofer',
        'fn_desunir_unidad_chofer',
        'fn_auth_login'
      )
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', fn_reg);
  END LOOP;
END $$;

-- 6. Migración idempotente de contraseñas en texto plano a bcrypt (cost 10)
DO $$
BEGIN
  SET LOCAL search_path = public, extensions;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'usuarios_auth' AND column_name = 'password'
  ) THEN
    UPDATE public.usuarios_auth
    SET password = crypt(password, gen_salt('bf', 10))
    WHERE password IS NOT NULL
      AND password <> ''
      AND password NOT LIKE '$2a$%'
      AND password NOT LIKE '$2b$%'
      AND password NOT LIKE '$2y$%';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'dash' AND column_name = 'contraseña'
  ) THEN
    UPDATE public.dash
    SET "contraseña" = crypt("contraseña", gen_salt('bf', 10))
    WHERE "contraseña" IS NOT NULL
      AND "contraseña" <> ''
      AND "contraseña" NOT LIKE '$2a$%'
      AND "contraseña" NOT LIKE '$2b$%'
      AND "contraseña" NOT LIKE '$2y$%';
  END IF;
END $$;

-- 7. RPC de autenticación segura con validación bcrypt + auto-migración retrocompatible
CREATE OR REPLACE FUNCTION public.fn_auth_login(p_usuario text, p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user record;
  v_is_bcrypt boolean;
  v_valid boolean := false;
BEGIN
  IF p_usuario IS NULL OR p_password IS NULL OR TRIM(p_usuario) = '' OR p_password = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Credenciales inválidas');
  END IF;

  SELECT id, usuario, rol, password INTO v_user
  FROM public.usuarios_auth
  WHERE LOWER(TRIM(usuario)) = LOWER(TRIM(p_usuario))
  LIMIT 1;

  IF v_user.id IS NOT NULL AND v_user.password IS NOT NULL THEN
    v_is_bcrypt := (
      v_user.password LIKE '$2a$%' OR
      v_user.password LIKE '$2b$%' OR
      v_user.password LIKE '$2y$%'
    );

    IF v_is_bcrypt THEN
      v_valid := (v_user.password = crypt(p_password, v_user.password));
    ELSE
      v_valid := (v_user.password = p_password);
      IF v_valid THEN
        UPDATE public.usuarios_auth
        SET password = crypt(p_password, gen_salt('bf', 10))
        WHERE id = v_user.id;
      END IF;
    END IF;
  END IF;

  IF NOT v_valid THEN
    RETURN jsonb_build_object('success', false, 'error', 'Credenciales inválidas');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_user.id,
    'usuario', UPPER(v_user.usuario),
    'rol', COALESCE(v_user.rol, 'operador'),
    'token', 'sb_rpc_' || v_user.id || '_' || EXTRACT(EPOCH FROM NOW())::bigint
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_auth_login(text, text) TO anon, authenticated, service_role;

-- ==============================================================================
-- [OPCIONAL - OPCIÓN B]: Descomentar únicamente si se desea bloquear toda
-- escritura directa desde PostgREST con rol 'anon' una vez desplegado el BFF:
--
-- REVOKE INSERT, UPDATE, DELETE ON TABLE
--   public.diagramas,
--   public.novedades,
--   public.choferes,
--   public.chofer_documentacion
-- FROM anon;
-- ==============================================================================

COMMIT;
