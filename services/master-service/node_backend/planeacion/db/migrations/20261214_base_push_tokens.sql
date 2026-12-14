-- Migración idempotente: registro de tokens FCM para notificaciones push a Jerarquía 2 (encargado_zona)
-- Capa C2 On-Demand (0 vistas SQL, relación 1:N por usuario, token único por dispositivo)

CREATE TABLE IF NOT EXISTS base.push_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    usuario_taller_id uuid NOT NULL REFERENCES base.usuarios_taller(id) ON DELETE CASCADE,
    fcm_token text NOT NULL UNIQUE,
    platform text NOT NULL DEFAULT 'android',
    app_version text,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_usuario
    ON base.push_tokens (usuario_taller_id);
