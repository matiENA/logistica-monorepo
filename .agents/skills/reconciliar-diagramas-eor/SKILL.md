---
name: reconciliar-diagramas-eor
description: >-
  Flujo agéntico de diagnóstico forense, resolución de conflictos Anti-Race y reconciliación
  quirúrgica entre Google Sheets (DIAGRAMAS EOR 2026/2027) y Supabase/EOR (public.diagramas).
  Usar ante inconsistencias entre Sheets y EOR, dudas sobre cuándo se modificó un diagrama,
  cortes post-cierre mensual o saltos de continuidad entre meses consecutivos.
---

# Flujo Agéntico de Reconciliación: Google Sheets ↔ Diagramas EOR (Supabase)

Este skill define el protocolo determinístico de 5 fases para diagnosticar, auditar forensemente y corregir inconsistencias de diagramas entre Google Sheets (`anual.diagramas_por_anio` en `services/master-service/sheets.config.json`) y Supabase (`public.diagramas`), utilizando la **Google Service Account** del proyecto (`gs account`: `serviceAccountAuth` / `getGoogleJwtClient`).

---

## Arquitectura de Prevención y Herramientas

- **Prevención automática (`services/master-service/node_backend/routes/diagramasSync.js`)**:
  - `buildVentanaDiagramasTargets` mantiene `mes_anterior` activo durante los días `1..7` cada 15 min y, a partir del día `8`, continúa reconciliándolo cada `60` minutos (`DIAGRAMAS_PREV_MONTH_RECONCILE_MIN`) respetando la cola `public.eor_sync_queue`.
- **Endpoint solo-lectura**: `GET /api/sync/diagramas/audit?meses=Nov-26,Dic-26&chofer=ADASME` (protegido con `SYNC_API_TOKEN` si está configurado).
- **CLI agéntica determinística**: `scripts/reconciliar_diagramas_sheets_eor.js`.

---

## Protocolo Operativo en 5 Fases

### Fase 1 — Identificación de Alcance y Autenticación (`gs account`)
1. Identificar el/los choferes reportados (nombre parcial, legajo o UUID) y la(s) pestaña(s) mensual(es) (`Nov-26`, `Dic-26`, `Ene-27`, etc.).
2. Verificar resolución de libro anual en `services/master-service/sheets.config.json`:
   - `2026` → `14jgQZF0gkbT7k3mps1k3dM3qtoaseoCOUfK4PFRozKU`
   - `2027` → `16dbl4zDPcornKTKoq5_Wm2M0qFiBhQzwAjKhUEHrbEw`
3. Usar siempre la **Google Service Account** del backend (`services/master-service/node_backend/.env` + `shared.js`), nunca credenciales OAuth personales sin acceso al Drive corporativo.

### Fase 2 — Auditoría Forense Solo-Lectura (`--dry-run --forensic`)
Ejecutar primero sin mutar la base de datos:

```powershell
node "scripts\reconciliar_diagramas_sheets_eor.js" --meses=Nov-26,Dic-26 --chofer="NOMBRE_O_LEGAJO" --forensic --json
```

Para auditar todo el mes o todo el año sin filtrar chofer:
```powershell
node "scripts\reconciliar_diagramas_sheets_eor.js" --meses=Nov-26,Dic-26 --forensic
node "scripts\reconciliar_diagramas_sheets_eor.js" --all-year=2026 --forensic
```

El agente debe inspeccionar en la salida JSON:
1. **`diferencias[].dias_divergentes`**: Valores en `Sheets` vs `DB` y **`km_registrado` (`public.choferes_km_mensual`)** por fecha. Un día marcado como `F` con `km_registrado = 0` o inicio `1` coincidente con cambio de unidad confirma qué fuente refleja la operación real.
2. **`diferencias[].continuidad_mes_siguiente`**: Valida si `ultimo_dia_sheets` o `ultimo_dia_db` enlaza sin saltos con el día 1 del mes siguiente (ej. `Nov 30 = 6` → `Dic 01 = 7`).
3. **`diferencias[].db_actualizado_el` / `db_actualizado_por`**: Determina cuándo y por qué canal se escribió Supabase (`NULL` = Sync desde Sheets; texto de usuario = edición desde EOR UI).
4. **`diferencias[].historial_cola_reciente` (`public.eor_sync_queue`)**: Verifica si EOR intentó escribir a Sheets o tuvo errores de matcheo.
5. **`drive_forensics`**: Lista `modifiedTime`, `lastModifyingUser` y `survivingRevisions`.
   - *Nota límite Google Drive API*: Google Drive purga automáticamente revisiones antiguas no fijadas (`keepForever`). Si las revisiones sobrevivientes ya contienen el cambio, acotar la ventana temporal combinando `MAX(actualizado_el)` de `public.diagramas` en ese mes (último momento en que el cron vio la planilla distinta) contra la revisión sobreviviente más antigua (`rev` exportable en XLSX) y recordar al usuario que el minuto/autor exacto a nivel celda solo vive en **Sheets Web UI → Clic derecho → Mostrar historial de ediciones** (si `Drive Activity API` no está habilitada).

### Fase 3 — Matriz de Decisión Anti-Race
Evaluar `politica_resolucion` antes de escribir:

| Política reportada | Condición detectada | Acción del Agente |
| :--- | :--- | :--- |
| **`BLOQUEADO_COLA_PENDIENTE`** | `eor_sync_queue` tiene `PENDIENTE`, `EN_PROCESO` o `COMPLETADO` `< 90s` | **NO sobrescribir desde Sheets**. Drenar cola primero (`POST /api/sync/queue/run`) y re-auditar. |
| **`REVISAR_ERROR_COLA`** | `eor_sync_queue` tiene `ERROR` reciente para ese chofer/pestaña | Reportar `error_detalle` al operador (ej. nombre distinto entre DB y Sheet) y confirmar cuál fuente prevalece antes de usar `--force`. |
| **`SHEETS_AUTORITATIVO`** | Cola limpia; `DB` desactualizada respecto a Sheets (típico post-día 7 o ajuste de cierre) | Proceder a Fase 4 (Sheets → Supabase) manteniendo `actualizado_por = NULL`. |

### Fase 4 — Remediación Quirúrgica (`--apply`)
Aplicar solo sobre el alcance validado:
```powershell
node "scripts\reconciliar_diagramas_sheets_eor.js" --meses=Nov-26 --chofer="ADASME" --apply
```
Reglas obligatorias de escritura:
1. Si hay ítems `PENDIENTE` en `eor_sync_queue`, drenarlos **antes** de leer/aplicar (ya integrado en `--apply`).
2. Persistir siempre `dias` (JSONB), `tira_dias` y `contabilizador` de forma atómica con **`actualizado_por = NULL`** para que el trigger `trg_sync_diagramas` **no** re-encole una escritura redundante hacia Google Sheets.
3. No modificar filas fuera del filtro solicitado sin confirmación del usuario (si la auditoría detecta otros choferes con drift en el mismo mes, listarlos claramente para aprobación).

### Fase 5 — Verificación Post-Remediación
Confirmar siempre:
1. `post_verificacion.diferencias_restantes === 0` en el script.
2. Que `public.fn_calendario_diagrama_km(chofer_id, ARRAY[mes_tab], NULL)` y `public.view_diagrama_mensual` reflejan la tira y el contabilizador actualizados.
3. Que `public.eor_sync_queue` no recibió filas espurias producto de la corrección.
