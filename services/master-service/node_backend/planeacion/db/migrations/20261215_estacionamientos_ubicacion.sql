-- ============================================================================
-- Migración idempotente: Zonas Habituales de Estacionamiento (V4.2)
-- Esquema: base
-- - Nueva tabla catálogo extensible: base.estacionamientos (Grupo G2 · Hot RAM C1)
-- - Seed inicial: Comedor, Pañol, Motos, Cargadero
-- - base.ubicacion: zone_id NULLABLE + estacionamiento_id FK NULLABLE + CHECK XOR
-- - Reutilización de llegada_zona_at / salida_at / actores UUID y uq_ubicacion_activa
-- - Actualización de base.fn_trg_ubicacion_validate_box_zone()
-- ============================================================================

BEGIN;

-- 1. Tabla catálogo extensible: base.estacionamientos
CREATE TABLE IF NOT EXISTS base.estacionamientos (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre     text NOT NULL,
  orden      smallint NOT NULL DEFAULT 100,
  activo     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_base_estacionamientos_nombre UNIQUE (nombre),
  CONSTRAINT chk_base_estacionamientos_nombre_no_vacio CHECK (length(btrim(nombre)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_base_estacionamientos_activos_orden
  ON base.estacionamientos USING btree (orden ASC, nombre ASC)
  WHERE activo = true;

-- RLS y permisos alineados a base.zones / base.boxes
ALTER TABLE base.estacionamientos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_base_estacionamientos_all" ON base.estacionamientos;
CREATE POLICY "pol_base_estacionamientos_all" ON base.estacionamientos
  FOR ALL TO authenticated, service_role
  USING (
    current_user = 'service_role'
    OR base.fn_es_usuario_taller_autorizado((SELECT auth.uid()))
    OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid()))
  )
  WITH CHECK (
    current_user = 'service_role'
    OR base.fn_es_usuario_taller_autorizado((SELECT auth.uid()))
    OR base.fn_es_user_coordinacion_autorizado((SELECT auth.uid()))
  );

GRANT ALL ON TABLE base.estacionamientos TO anon, authenticated, service_role;

-- Trigger LISTEN/NOTIFY cross-instance para propagar altas/ediciones desde Supabase Studio a Hot RAM C1
DROP TRIGGER IF EXISTS trg_notify_estacionamientos_changed ON base.estacionamientos;
CREATE TRIGGER trg_notify_estacionamientos_changed
  AFTER INSERT OR UPDATE OR DELETE ON base.estacionamientos
  FOR EACH STATEMENT EXECUTE FUNCTION base.fn_notify_board_changed();

-- 2. Seed inicial idempotente de zonas habituales de estacionamiento
INSERT INTO base.estacionamientos (nombre, orden, activo)
VALUES
  ('Comedor', 10, true),
  ('Pañol', 20, true),
  ('Motos', 30, true),
  ('Cargadero', 40, true)
ON CONFLICT (nombre) DO NOTHING;

-- 3. Alteración de base.ubicacion: zone_id NULLABLE + estacionamiento_id FK NULLABLE + XOR
ALTER TABLE base.ubicacion
  ALTER COLUMN zone_id DROP NOT NULL;

ALTER TABLE base.ubicacion
  ADD COLUMN IF NOT EXISTS estacionamiento_id uuid NULL
    REFERENCES base.estacionamientos(id) ON DELETE RESTRICT;

ALTER TABLE base.ubicacion
  DROP CONSTRAINT IF EXISTS chk_ubicacion_destino_xor;

ALTER TABLE base.ubicacion
  ADD CONSTRAINT chk_ubicacion_destino_xor
  CHECK (
    (zone_id IS NOT NULL AND estacionamiento_id IS NULL)
    OR
    (
      zone_id IS NULL
      AND estacionamiento_id IS NOT NULL
      AND box_id IS NULL
      AND estado IS NULL
      AND ingreso_box_at IS NULL
      AND entregado_at IS NULL
      AND entregado_por_id IS NULL
      AND entregado_destino_zone_id IS NULL
    )
  );

CREATE INDEX IF NOT EXISTS idx_base_ubicacion_estacionamiento_id
  ON base.ubicacion USING btree (estacionamiento_id)
  WHERE estacionamiento_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_base_ubicacion_estacionamiento_activo
  ON base.ubicacion USING btree (circuito_id, alcance)
  WHERE estacionamiento_id IS NOT NULL
    AND salida_at IS NULL
    AND anulado_at IS NULL;

-- 4. Actualización de base.fn_trg_ubicacion_validate_box_zone() para soportar estacionamientos XOR
CREATE OR REPLACE FUNCTION base.fn_trg_ubicacion_validate_box_zone()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  v_box_zone_id uuid;
  v_box_name text;
  v_permite_adentro boolean;
  v_permite_afuera boolean;
  v_est_activo boolean;
  v_est_nombre text;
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

  -- Validación XOR de destino físico (Zona vs Estacionamiento)
  IF NEW.estacionamiento_id IS NOT NULL THEN
    IF NEW.zone_id IS NOT NULL OR NEW.box_id IS NOT NULL OR NEW.estado IS NOT NULL OR NEW.ingreso_box_at IS NOT NULL THEN
      RAISE EXCEPTION 'CONFLICT: Una ubicación de estacionamiento no puede tener zone_id, box_id, estado ni ingreso_box_at.';
    END IF;

    IF TG_OP = 'INSERT' OR NEW.estacionamiento_id IS DISTINCT FROM OLD.estacionamiento_id THEN
      SELECT e.nombre, e.activo
      INTO v_est_nombre, v_est_activo
      FROM base.estacionamientos e
      WHERE e.id = NEW.estacionamiento_id;

      IF v_est_nombre IS NULL THEN
        RAISE EXCEPTION 'El estacionamiento (%) no existe en base.estacionamientos.', NEW.estacionamiento_id;
      END IF;

      IF NOT COALESCE(v_est_activo, false) THEN
        RAISE EXCEPTION 'CONFLICT: El estacionamiento % se encuentra inactivo.', v_est_nombre;
      END IF;
    END IF;
  ELSE
    IF NEW.zone_id IS NULL THEN
      RAISE EXCEPTION 'CONFLICT: base.ubicacion requiere zone_id o estacionamiento_id.';
    END IF;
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
           OR NEW.estacionamiento_id IS DISTINCT FROM OLD.estacionamiento_id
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
$function$;

COMMIT;
