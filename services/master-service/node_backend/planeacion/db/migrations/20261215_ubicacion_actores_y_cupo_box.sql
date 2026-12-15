-- ============================================================================
-- Migración idempotente: Trazabilidad de Actores UUID + Cupo Físico de Boxes
-- Esquema: base (V4.1)
-- Regla vigente de cupo: MAX_ACTIVE_PER_BOX_ESTADO = 2 (4 máx por box: 2 adentro + 2 afuera)
-- Nota de reversión a 1+1=2: ver procesos/cupo_boxes_reversion_2_a_1.md en Vault db
-- ============================================================================

BEGIN;

-- 1. Columnas de atribución de interacción en base.ubicacion
ALTER TABLE base.ubicacion
  ADD COLUMN IF NOT EXISTS llegada_por_id uuid NULL REFERENCES base.usuarios_taller(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ingreso_box_por_id uuid NULL REFERENCES base.usuarios_taller(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS salida_por_id uuid NULL REFERENCES base.usuarios_taller(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ultimo_usuario_id uuid NULL,
  ADD COLUMN IF NOT EXISTS ultimo_usuario_origen text NULL,
  ADD COLUMN IF NOT EXISTS ultima_interaccion_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE base.ubicacion
  DROP CONSTRAINT IF EXISTS chk_ubicacion_ultimo_usuario_origen;

ALTER TABLE base.ubicacion
  ADD CONSTRAINT chk_ubicacion_ultimo_usuario_origen
  CHECK (ultimo_usuario_origen IS NULL OR ultimo_usuario_origen IN ('taller', 'coordinacion'));

-- 2. Columna de actor de completado en base.circuitos_intervenciones
ALTER TABLE base.circuitos_intervenciones
  ADD COLUMN IF NOT EXISTS completado_por_id uuid NULL REFERENCES base.usuarios_taller(id) ON DELETE SET NULL;

-- 3. Backfill idempotente sobre registros previos sin trazabilidad de última interacción
UPDATE base.ubicacion
SET
  ultima_interaccion_at = COALESCE(entregado_at, salida_at, ingreso_box_at, llegada_zona_at, updated_at, now()),
  ultimo_usuario_id = COALESCE(ultimo_usuario_id, entregado_por_id, anulado_por_id, usuarios_ids[1]),
  ultimo_usuario_origen = COALESCE(
    ultimo_usuario_origen,
    CASE
      WHEN entregado_por_id IS NOT NULL OR usuarios_ids[1] IS NOT NULL THEN 'taller'
      WHEN anulado_origen IN ('taller', 'coordinacion') THEN anulado_origen
      ELSE NULL
    END
  )
WHERE ultimo_usuario_id IS NULL
  AND (entregado_por_id IS NOT NULL OR anulado_por_id IS NOT NULL OR cardinality(usuarios_ids) > 0);

-- 4. Índices B-Tree y GIN para consultas C2 On-Demand (0 FKs sin índice)
CREATE INDEX IF NOT EXISTS idx_base_ubicacion_llegada_por_id
  ON base.ubicacion USING btree (llegada_por_id)
  WHERE llegada_por_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_base_ubicacion_ingreso_box_por_id
  ON base.ubicacion USING btree (ingreso_box_por_id)
  WHERE ingreso_box_por_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_base_ubicacion_salida_por_id
  ON base.ubicacion USING btree (salida_por_id)
  WHERE salida_por_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_base_ubicacion_ultimo_usuario_id
  ON base.ubicacion USING btree (ultimo_usuario_id)
  WHERE ultimo_usuario_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_base_ubicacion_usuarios_gin
  ON base.ubicacion USING gin (usuarios_ids);

CREATE INDEX IF NOT EXISTS idx_base_ubicacion_cumplimientos_time
  ON base.ubicacion USING btree (salida_at DESC)
  WHERE salida_at IS NOT NULL AND anulado_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_base_ubicacion_box_estado_activo
  ON base.ubicacion USING btree (box_id, estado)
  WHERE box_id IS NOT NULL
    AND estado IS NOT NULL
    AND salida_at IS NULL
    AND anulado_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_base_intervenciones_completado_por_id
  ON base.circuitos_intervenciones USING btree (completado_por_id)
  WHERE completado_por_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_base_intervenciones_cumplimientos_time
  ON base.circuitos_intervenciones USING btree (termino_at DESC)
  WHERE termino_at IS NOT NULL AND anulado_at IS NULL;

-- 5. Trigger ACID de Cupo Físico por (box_id, estado)
--    Regla vigente: máx. 2 registros activos en base.ubicacion por estado (2 adentro + 2 afuera = 4 por box).
--    Zonas sin boxes (box_id IS NULL) quedan exentas.
CREATE OR REPLACE FUNCTION base.fn_trg_ubicacion_enforce_box_capacity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_max_per_estado CONSTANT integer := 2;
  v_box_name text;
  v_permite_adentro boolean;
  v_permite_afuera boolean;
  v_active_count integer := 0;
BEGIN
  IF NEW.box_id IS NULL
     OR NEW.estado IS NULL
     OR NEW.salida_at IS NOT NULL
     OR NEW.anulado_at IS NOT NULL
  THEN
    RETURN NEW;
  END IF;

  -- Solo revalidar cuando ingresa o cambia de box/estado o reabre
  IF TG_OP = 'UPDATE'
     AND NEW.box_id IS NOT DISTINCT FROM OLD.box_id
     AND NEW.estado IS NOT DISTINCT FROM OLD.estado
     AND OLD.salida_at IS NULL
     AND OLD.anulado_at IS NULL
  THEN
    RETURN NEW;
  END IF;

  -- Serializar concurrencia sobre el box físico
  SELECT b.box_name, b.permite_adentro, b.permite_afuera
  INTO v_box_name, v_permite_adentro, v_permite_afuera
  FROM base.boxes b
  WHERE b.id = NEW.box_id
  FOR UPDATE;

  IF v_box_name IS NULL THEN
    RAISE EXCEPTION 'El Box (%) no existe en base.boxes.', NEW.box_id;
  END IF;

  IF NEW.estado = 'adentro' AND NOT COALESCE(v_permite_adentro, true) THEN
    RAISE EXCEPTION 'CONFLICT: El Box % no admite posicionamiento ADENTRO.', v_box_name;
  END IF;

  IF NEW.estado = 'afuera' AND NOT COALESCE(v_permite_afuera, true) THEN
    RAISE EXCEPTION 'CONFLICT: El Box % no admite posicionamiento AFUERA.', v_box_name;
  END IF;

  SELECT COUNT(*)::integer
  INTO v_active_count
  FROM base.ubicacion u
  WHERE u.box_id = NEW.box_id
    AND u.estado = NEW.estado
    AND u.salida_at IS NULL
    AND u.anulado_at IS NULL
    AND u.id IS DISTINCT FROM NEW.id;

  IF v_active_count >= v_max_per_estado THEN
    RAISE EXCEPTION 'CONFLICT: Cupo completo en Box % (% · máx. % por estado).',
      v_box_name, upper(NEW.estado), v_max_per_estado;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_base_ubicacion_enforce_box_capacity ON base.ubicacion;
CREATE TRIGGER trg_base_ubicacion_enforce_box_capacity
BEFORE INSERT OR UPDATE OF box_id, estado, salida_at, anulado_at ON base.ubicacion
FOR EACH ROW EXECUTE FUNCTION base.fn_trg_ubicacion_enforce_box_capacity();

COMMIT;
