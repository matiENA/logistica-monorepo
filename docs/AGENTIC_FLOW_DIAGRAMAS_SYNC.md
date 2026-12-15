# Flujo Agéntico de Reconciliación: Google Sheets ↔ Diagramas EOR

Documentación arquitectónica y operativa del flujo agéntico implementado para detectar, auditar forensemente y resolver inconsistencias entre las planillas anuales de Diagramas en Google Sheets (`DIAGRAMAS EOR 2026/2027`) y Supabase/EOR (`public.diagramas`).

---

## 1. Caso Raíz Analizado: `ADASME RODRIGO NADIN` (`Nov-26`)

### Qué ocurrió
- **Planilla Google Sheets (`Nov-26`, Fila 8)**:
  - `24-11`: **`F`** (Franco)
  - `25-11`..`30-11`: **`1, 2, 3, 4, 5, 6`** (inicio de nuevo diagrama, en continuidad directa con `Dic-26` días `1..14` = `7..20`).
  - Contabilizador real: **20 trabajados, 10 francos**.
- **Supabase (`public.diagramas`, antes de la corrección)**:
  - `2026-11-24..30`: **`15, 16, 17, 18, 19, 20, 21`** (`actualizado_el = 2026-11-29T13:32:38.534Z`, `actualizado_por = NULL`, 0 registros en `eor_sync_queue`).
  - Contabilizador desactualizado: **21 trabajados, 9 francos**.
- **Validación cruzada con KM (`public.choferes_km_mensual`)**:
  - `2026-11-23` y `2026-11-24`: **0 km** (sin viajes).
  - `2026-11-25`: **127.66 km** con cambio de unidad (`UTE 501` → `UTE 460`).
  - Confirma que Google Sheets (`F` el 24/11 e inicio `1` el 25/11) reflejaba la operación real.

### Por qué se produjo el desfase (Root Cause)
1. En `services/master-service/node_backend/routes/diagramasSync.js`, `sincronizarVentanaDiagramasDesdeSheets` utilizaba `diasTransicionLecturaDual = 7` como corte duro: sincronizaba `mes_anterior` (`Nov-26`) únicamente del día **1 al 7** de diciembre.
2. El último ciclo observado con actualizaciones en `Nov-26` ocurrió el **07/12/2026 16:34 AR** (`2026-12-07T19:34:14.484Z`). A partir del **08/12/2026**, `Nov-26` dejó de consultarse.
3. Los ajustes de cierre realizados en Sheets sobre `Nov-26` después de ese corte (entre **07/12/2026 16:34 AR** y **14/12/2026 14:47:36 AR**, revisión Drive `21980` donde ya figuraba `F,1,2,3,4,5,6`) nunca llegaron a Supabase.

---

## 2. Diagrama del Flujo Agéntico (Prevención + Remediación)

```mermaid
flowchart TD
    Trigger(["Deteccion: Reporte Operativo / Scheduler P5 / GET /api/sync/diagramas/audit"]) --> Auth["Fase 1: Autenticacion GS Account (Service Account JWT + Pool PG Directo)"]
    Auth --> DrainCheck{"Hay items PENDIENTE en eor_sync_queue?"}
    DrainCheck -->|"Si (Prioridad Front -> DB -> Sheets)"| Drain["Drenar eor_sync_queue hacia Google Sheets"]
    Drain --> Diff
    DrainCheck -->|"No"| Diff["Fase 2: Diffing Canonico + Auditoria Forense (evaluarPlanillaDiagramasVsDb)"]

    Diff --> Signals["Senales Cruzadas: 1) KM en choferes_km_mensual 2) Continuidad Mes M -> Mes M+1 3) Drive Revisions 4) Cola eor_sync_queue"]
    Signals --> DiffFound{"Diferencias Sheets vs DB?"}

    DiffFound -->|"0 diferencias"| Clean(["Estado Consistente (0 escrituras / Zero Egress)"])
    DiffFound -->|"1+ diferencias"| Policy{"Fase 3: Politica Anti-Race por Chofer"}

    Policy -->|"PENDIENTE / EN_PROCESO / COMPLETADO < 90s"| Blocked["BLOQUEADO_COLA_PENDIENTE: Proteger edicion EOR UI; no pisar desde Sheets"]
    Policy -->|"ERROR previo en cola"| Review["REVISAR_ERROR_COLA: Escalar discrepancia de mapeo al operador"]
    Policy -->|"Cola limpia (SHEETS_AUTORITATIVO)"| Apply["Fase 4: Upsert Atomico en public.diagramas (actualizado_por = NULL -> evita loop en trg_sync_diagramas)"]

    Apply --> Verify["Fase 5: Post-Verificacion en fn_calendario_diagrama_km, view_diagrama_mensual y SSE ReactivityHub"]
    Verify --> Clean
```

---

## 3. Componentes Implementados

| Componente | Ubicación | Función |
| :--- | :--- | :--- |
| **Skill Agéntico** | [SKILL.md](file:///c:/Users/Matias%20Rodriguez/Documents/logistica-monorepo/.agents/skills/reconciliar-diagramas-eor/SKILL.md) | Instrucciones ejecutables de 5 fases para agentes futuros en este repositorio. |
| **CLI Agéntica y Forense** | [reconciliar_diagramas_sheets_eor.js](file:///c:/Users/Matias%20Rodriguez/Documents/logistica-monorepo/scripts/reconciliar_diagramas_sheets_eor.js) | Auditoría `--dry-run`, forensics (`--forensic`), salida `--json` y remediación segura `--apply`. |
| **Prevención en Producción + Endpoint** | [diagramasSync.js](file:///c:/Users/Matias%20Rodriguez/Documents/logistica-monorepo/services/master-service/node_backend/routes/diagramasSync.js) | `buildVentanaDiagramasTargets` mantiene reconciliación horaria de `mes_anterior` pasada la ventana de 7 días; expone `GET /api/sync/diagramas/audit`. |

---

## 4. Comandos Rápidos (Windows PowerShell 5.1)

```powershell
Set-Location "c:\Users\Matias Rodriguez\Documents\logistica-monorepo"

# 1. Auditoria forense de solo lectura para un chofer y meses consecutivos
node "scripts\reconciliar_diagramas_sheets_eor.js" --meses=Nov-26,Dic-26 --chofer="ADASME" --forensic

# 2. Auditoria forense de todo un mes en JSON (consumo por agente / automatizacion)
node "scripts\reconciliar_diagramas_sheets_eor.js" --mes=Nov-26 --forensic --json

# 3. Reconciliacion segura (Sheets -> Supabase) respetando eor_sync_queue
node "scripts\reconciliar_diagramas_sheets_eor.js" --mes=Nov-26 --apply
```
