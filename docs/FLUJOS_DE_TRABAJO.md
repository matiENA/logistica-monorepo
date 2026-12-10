# Diagramas de Flujos de Trabajo — Sistema Base (Coordinación, Taller y QR)

Documentación integral de todos los flujos de trabajo del sistema en `logistica-monorepo`, contrastada contra `services/master-service/node_backend/planeacion/routes/planeacionRoutes.js`, `services/master-service/node_backend/planeacion/services/hotRamBaseService.js`, `scripts/migracion_salio_con_pendientes.js` y `apps/base-frontend/src/components/qr/*`.

---

## Matriz de Roles y Alcance Operativo

| Rol | Superficie | Permisos Clave |
| :--- | :--- | :--- |
| **Coordinación** (`coordinacion`) | `/coordinacion` | Alta/baja de circuitos, crear/editar/eliminar Holds, reordenar procesos, desenganchar/reenganchar, `DESHACER`, `REVERTIR_A_HOLD`, `REINTEGRAR_A_PREASIGNADO`, `REABRIR`, `FINALIZAR` (incluyendo salida parcial con pendientes), `entregar`, `ARCHIVAR`, reasignar encargados/operarios de zona/box. |
| **Encargado de Zona** (`encargado_zona`, j1) | `/taller` y `/qr` | Escaneo QR (`resolve`, `alta-circuito`, `llegada-zona`, `salida`, `entregar`), activar holds, asignar/cambiar box (`adentro`/`afuera`), gestionar operarios (`PATCH /taller/operarios/:id/box`, `DELETE /procesos/:id/usuarios/:operarioId`), completar su asignación (`completar-asignacion`), **salida con tareas pendientes** (`openCount > 1` permitido para cualquier `encargado_zona` de esa zona), **retoma no-destructiva** desde `TERMINADO`, `DESHACER` en su zona, `VOLVER_A_RESERVADO`, `REABRIR`. |
| **Operario** (`operario`) | `/taller` | Iniciar/operar tarea asignada en box (`INICIAR`), agregar notas. No puede eliminar holds, ni quitar operarios, ni deshacer cards, ni sacar cards con encargado asignado en Taller, ni archivar circuitos. |

---

## 1. Ciclo de Vida Global del Circuito y Proceso

Cubre todas las rutas desde el ingreso de la unidad a Base hasta su entrega, egreso y archivo en `base.procesos_cold`.

```mermaid
flowchart TD
    Start(["Unidad llega a Base"]) --> EntryChoice{"Canal de Alta"}

    EntryChoice -->|"Coordinacion: POST /circuitos"| CircuitoAbierto["Circuito Abierto (base.circuitos) - egreso_at = NULL"]
    EntryChoice -->|"QR Encargado: GET /qr/resolve"| QrCheck{"Validacion QR"}

    QrCheck -->|"Tractor no registrado"| QrBlock1["Bloqueado: Tractor no existe en base.tractores"]
    QrCheck -->|"Semi acoplado ya en circuito"| QrBlock2["Bloqueado: Semi ya posee circuito abierto"]
    QrCheck -->|"OK: POST /qr/alta-circuito"| QrOpt{"registrarLlegadaZona?"}

    QrOpt -->|"No (solo ingreso a Base)"| CircuitoAbierto
    QrOpt -->|"Si (con OT opcionales)"| Reservado["RESERVADO en Zona - llegada_zona_at != NULL, box_id = NULL"]

    CircuitoAbierto --> NextStep{"Siguiente Paso"}
    NextStep -->|"Coordinacion: POST /holds"| Preasignado["PREASIGNADO / HOLD - llegada_zona_at = NULL, ingreso_box_at = NULL"]
    NextStep -->|"QR: POST /qr/llegada-zona"| Reservado
    NextStep -->|"Taller/Coord: POST /procesos/llegada"| EnBox["EN BOX (adentro / afuera) - ingreso_box_at != NULL"]

    Preasignado -->|"POST /holds/:id/activar (sin iniciar)"| Reservado
    Preasignado -->|"POST /holds/:id/activar (iniciarInmediato + boxId)"| EnBox
    Preasignado -->|"QR: POST /qr/llegada-zona"| Reservado

    Reservado -->|"PATCH /procesos/:id (boxId + estado + action: INICIAR)"| EnBox
    EnBox -->|"PATCH /procesos/:id (boxId / estado: adentro o afuera)"| EnBox

    EnBox -->|"FINALIZAR o POST /qr/salida (openCount = 1)"| Terminado["TERMINADO - salida_at != NULL, salio_con_pendientes = false"]
    EnBox -->|"FINALIZAR o POST /qr/salida (openCount > 1)"| TerminadoParcial["TERMINADO CON PENDIENTES - salio_con_pendientes = true, encargado_id = NULL + regenera faltantes en PREASIGNADO"]
    Reservado -->|"QR: POST /qr/salida"| Terminado

    TerminadoParcial -->|"Retomar faltantes (REABRIR no-destructivo / activarHold)"| EnBox
    TerminadoParcial -->|"POST /procesos/:id/entregar o POST /qr/entregar (ignora misma zona)"| Entregado["ENTREGADO A SIGUIENTE ZONA - entregado_at != NULL"]

    Terminado -->|"POST /procesos/:id/entregar o POST /qr/entregar"| Entregado
    Entregado -->|"Nuevo proceso en zona destino"| NextStep

    Terminado -->|"POST /circuitos/:id/baja o action: ARCHIVAR"| Cerrado["CIRCUITO CERRADO - egreso_at != NULL"]
    CircuitoAbierto -->|"POST /circuitos/:id/baja"| Cerrado

    Cerrado -->|"POST /board/archive-cold o fn_archivar_circuitos_semanal / fn_cerrar_circuito_directo_cold"| Cold(["ARCHIVADO EN COLD - base.procesos_cold + archived_at != NULL"])
```

---

## 2. Mapa Completo de Cancelaciones, Anulaciones y Reversiones

Todas las marchas atrás, cancelaciones parciales/totales y restricciones de rol implementadas en el sistema.

```mermaid
flowchart TD
    subgraph Pre["1. Cancelacion de Preasignacion (Hold)"]
        H1["PREASIGNADO / HOLD"] -->|"DELETE /holds/:id (Solo Coordinacion)"| HDel["Eliminado fisicamente"]
    end

    subgraph Anulacion["2. Anulacion de Card Individual (DESHACER)"]
        P_Any["PREASIGNADO / RESERVADO / EN BOX (salida_at = NULL)"] -->|"PATCH /procesos/:id action: DESHACER (Coord o Encargado de zona)"| Anulado["ANULADO (anulado_at, anulado_origen, anulado_por_id)"]
        Anulado -->|"Permanece en timeline y pasa a Cold al cerrar"| Cold1["Historial / v_circuito_timeline"]
    end

    subgraph Reversiones["3. Reversiones y Retoma No-Destructiva"]
        BoxState["EN BOX (ingreso_box_at != NULL)"] -->|"action: DESHACER_INICIO"| ReservadoState["RESERVADO (llegada_zona_at != NULL)"]
        BoxState -->|"action: VOLVER_A_RESERVADO (cierra actual y abre nuevo en misma zona)"| ReservadoState
        ReservadoState -->|"action: REVERTIR_A_HOLD (UPDATE in-place, mismo UUID)"| HoldState["PREASIGNADO / HOLD (bloqueado en Taller si ya entro a box)"]
        TermState["TERMINADO (salida_at != NULL)"] -->|"REABRIR (mismo encargado + mismo box + !salio_con_pendientes)"| Reabierto["REABIERTO in-place (a Reservado o a Box)"]
        TermState -->|"REABRIR (salio_con_pendientes O otro usuario/box)"| RetomaNoDestructiva["Activa hold propio del actor UUID o inserta nueva fila (NO revierte TERMINADO previo)"]
        TermState -->|"action: REINTEGRAR_A_PREASIGNADO"| HoldState
        Anulado2["ANULADO"] -->|"action: REINTEGRAR_A_PREASIGNADO"| HoldState
    end

    subgraph Operarios["4. Desasignacion de Operario"]
        OpAct["Operario en proceso activo"] -->|"DELETE /procesos/:id/usuarios/:operarioId (Exclusivo encargado_zona j1)"| OpRem["Removido de usuarios_ids"]
        OpBox["Operario en Box"] -->|"PATCH /taller/operarios/:id/box (boxId: null)"| OpLibre["Operario sin box asignado"]
    end

    subgraph BajaTotal["5. Baja / Cierre Total del Circuito"]
        CircAct["Circuito en cualquier estado"] -->|"POST /circuitos/:id/baja o action: ARCHIVAR (Exclusivo Coordinacion)"| CircBaja["egreso_at != NULL (pasos abiertos pasan incompletos a Cold)"]
    end
```

---

## 3. Flujo Complejo Probado: Intervención Taller → Salida a Otra Zona → Regreso a Taller

Secuencia validada donde una unidad es intervenida en Taller, sale hacia una zona externa y luego retorna a Taller manteniendo un único `circuito_id` y trazabilidad cronológica continua en `v_circuito_timeline`.

```mermaid
sequenceDiagram
    actor EncTaller as Encargado Taller (j1)
    actor OpTaller as Operario Taller
    participant API as Backend API / Hot RAM
    actor EncOtra as Encargado Otra Zona (j1)

    Note over EncTaller,API: Fase 1 - Ingreso e Intervencion en Taller
    EncTaller->>API: POST /qr/alta-circuito (o /qr/llegada-zona)
    API-->>EncTaller: Proceso #1 RESERVADO en Taller (circuito_id = C1)
    EncTaller->>API: PATCH /procesos/P1 (boxId, estado: adentro, action: INICIAR)
    OpTaller->>API: POST /procesos/P1/notas (registro tecnico de intervencion)

    Note over EncTaller,EncOtra: Fase 2 - Salida de Taller hacia Otra Zona
    EncTaller->>API: PATCH /procesos/P1 (action: FINALIZAR) o POST /qr/salida
    API-->>EncTaller: P1 TERMINADO + evento unidad_salida_hold
    EncTaller->>API: POST /procesos/P1/entregar (o /qr/entregar, destinoZoneId = OtraZona)
    API-->>EncOtra: P1 ENTREGADO -> tablero actualizado (planeacion_board_updated)

    Note over EncOtra,API: Fase 3 - Operacion en Otra Zona
    EncOtra->>API: POST /qr/llegada-zona (dominioTractor)
    API-->>EncOtra: Proceso #2 RESERVADO en OtraZona (mismo circuito_id = C1)
    EncOtra->>API: PATCH /procesos/P2 (boxId, action: INICIAR)
    EncOtra->>API: POST /qr/salida (o action: FINALIZAR)
    API-->>EncOtra: P2 TERMINADO
    EncOtra->>API: POST /qr/entregar (destinoZoneId = Taller)

    Note over EncTaller,API: Fase 4 - Regreso a Taller (Rework / Continuacion)
    EncTaller->>API: POST /qr/llegada-zona (dominioTractor)
    API-->>EncTaller: Proceso #3 RESERVADO en Taller (mismo circuito_id = C1)
    EncTaller->>API: PATCH /procesos/P3 (boxId, action: INICIAR -> FINALIZAR)
    Note over API: v_circuito_timeline consolida P1 -> P2 -> P3 en orden cronologico
```

---

## 4. Flujo Complejo Probado: Multitask (Checkbox, Salida con Pendientes, Pill y Retoma No-Destructiva)

Modela la operación concurrente en una misma zona: cards mergeadas con múltiples encargados, delegación ACID por checkbox propio, **salida con tareas pendientes (`openCount > 1`) sin anular ni atribuir `tz` terminado a un usuario pendiente**, regeneración de faltantes en `PREASIGNADO` con pills ámbar (`CON PENDIENTES · N` / `FALTANTES · N` / `TALLER · Parcial`) y retoma desde `TERMINADO` por otro box/usuario sin revertir la salida previa.

```mermaid
flowchart TD
    subgraph MultiEncargado["A. Card Mergeada de Zona (Multi-Encargado)"]
        M1["Circuito C1 con N asignaciones en TALLER (EncA titular en Box 1 + EncB pendiente)"] --> M2{"Accion en /taller o /qr"}
        M2 -->|"Checkbox propio: POST /procesos/:id/completar-asignacion"| M3{"Quedan asignaciones pendientes?"}
        M3 -->|"Si (EncB pendiente)"| M4["Cierra asignacion de EncA con su UUID y delega ACID a EncB"]
        M4 --> M5["EncB termina (openCount = 1) -> TERMINADO completo"]
        M3 -->|"No (era el ultimo)"| M5

        M2 -->|"Salida directa con openCount > 1 (FINALIZAR / Swipe / POST /qr/salida)"| P1["TX ACID Salida Parcial (cualquier encargado_zona de TALLER o Coord)"]
        P1 --> P2["P_stay en TERMINADOS: salida_at = now, anulado_at = NULL, encargado_id = NULL, salio_con_pendientes = true"]
        P1 --> P3["Regenera PREASIGNADO para EncA + conserva EncB en PREASIGNADOS"]
        P2 --> P4["UI: Pill ambar CON PENDIENTES · N + Timeline TALLER · Parcial + siguiente_destino ignora TALLER"]
        P3 --> P5["UI: Pill ambar FALTANTES · N + checklist solo con faltantes"]
        P2 -->|"Retoma desde TERMINADO a otro Box o por otro UUID (REABRIR)"| P6["Activa PREASIGNADO propio del actor UUID o crea fila nueva (NO revierte P_stay)"]
    end

    subgraph MultiBoxOp["B. Multi-Operario y Multi-Box en Taller"]
        O1["Encargado Zona (j1) abre manage_operarios"] --> O2["PATCH /taller/operarios/:id/box con boxIds: [Box 1, Box 2]"]
        O2 --> O3["Operario vinculado a multiples boxes y sincronizado en usuarios_ids activos"]
        O3 --> O4{"Ajuste puntual en proceso activo?"}
        O4 -->|"Sumar/quitar en card"| O5["PATCH /procesos/:id (usuariosIds)"]
        O4 -->|"Remover 1 operario puntual"| O6["DELETE /procesos/:id/usuarios/:operarioId (exclusivo encargado_zona j1)"]
        O4 -->|"Reordenar prioridades"| O7["PATCH /circuitos/:id/procesos-orden (Coordinacion)"]
    end
```

---

## 5. Flujo Complejo Probado: Salida por Otro Usuario

Escenario donde un usuario diferente al que inició o estuvo asignado a la tarea ejecuta la salida (completa o parcial con tareas pendientes) o entrega (vía escaneo QR o tablero), preservando auditoría y evitando atribuir un `tz` de terminado al UUID de un usuario que no completó su tarea.

```mermaid
sequenceDiagram
    actor UserA as Usuario A (Titular inicial en Box)
    actor UserB as Usuario B (Otro Encargado de la Zona o Coord)
    participant Auth as Auth & Role Guard
    participant API as Hot RAM / PostgreSQL
    participant WS as Socket.IO (Zona / Tablero)

    UserA->>API: Interviene unidad en Box (encargado_id = UserA)
    Note over UserA,UserB: UserA no cierra en sistema; UserB registra salida

    UserB->>Auth: POST /qr/salida o PATCH /procesos/:id (action: FINALIZAR)
    Auth->>Auth: Valida sesion (requireEncargadoZonaAuth o requireTallerOrCoordinacionAuth)

    alt openCount > 1 (Salida con tareas pendientes)
        Auth->>API: Cierra P_stay con salio_con_pendientes = true, encargado_id = NULL, anulado_at = NULL
        API->>API: Regenera PREASIGNADO para UserA + agrupa faltantes en PREASIGNADOS
        API->>WS: Emite planeacion_board_updated + unidad_salida_hold (ignora misma zona)
        API-->>UserB: 200 OK (salio_con_pendientes: true)
    else openCount = 1 (Salida completa)
        Auth->>API: Registra salida_at, salio_con_pendientes = false
        API->>WS: Emite planeacion_board_updated + unidad_salida_hold
        API-->>UserB: 200 OK (proceso TERMINADO)
    end

    opt Entrega posterior por Usuario B
        UserB->>API: POST /qr/entregar o POST /procesos/:id/entregar (destinoZoneId != zone_id)
        API->>API: Registra entregado_at, entregado_por_id = UserB, entregado_destino_zone_id
        API->>WS: Emite planeacion_board_updated (action: PROCESO_ENTREGADO)
    end
```

---

## 6. Flujo de Desenganche y Reenganche Tractor / Semi sin Split

Refleja el modelo introducido en `migrar_desenganche_sin_split.ts` (10/12), donde `base.circuitos` **no se parte** en circuitos hijos sino que alterna su estado `desenganchado` y habilita procesos paralelos por `alcance` (`CONJUNTO | TRACTOR | SEMI`).

```mermaid
stateDiagram-v2
    [*] --> Conjunto: Alta Circuito (tractor_id + semi_id), desenganchado = false

    Conjunto --> Desenganchado: fn_desenganchar_circuito() -> desenganchado = true, pausa pasos CONJUNTO

    state Desenganchado {
        [*] --> Paralelo
        state Paralelo {
            Tractor: Procesos alcance = TRACTOR (uq_procesos_activo por circuito + alcance)
            --
            Semi: Procesos alcance = SEMI (uq_procesos_activo por circuito + alcance)
        }
        note right of Paralelo
            Notas creadas en este estado se marcan
            automaticamente con en_desunion = true
        end note
    }

    Desenganchado --> CheckReenganche: fn_reenganchar_circuito()

    state CheckReenganche <<choice>>
    CheckReenganche --> Bloqueado: Existen pasos TRACTOR/SEMI abiertos
    Bloqueado --> Desenganchado: Finalizar o anular pasos abiertos
    CheckReenganche --> Conjunto: 0 pasos TRACTOR/SEMI abiertos -> reactiva CONJUNTO

    Conjunto --> CerradoCold: fn_cerrar_circuito_directo_cold(EGRESO) o POST /circuitos/:id/baja
    Desenganchado --> CerradoCold: fn_cerrar_circuito_directo_cold(NUEVO_ENGANCHE | EGRESO) -> base.procesos_cold

    CerradoCold --> [*]
```
