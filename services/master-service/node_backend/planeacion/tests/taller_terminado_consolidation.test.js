"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const {
    buildTerminadoPendingTaskMessage,
    notifyTerminadoPendingEncargados,
} = require("../services/pushNotificationService.js");
const { hotRamBaseService } = require("../services/hotRamBaseService.js");
const { createPlaneacionRouter } = require("../routes/planeacionRoutes.js");

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

test("buildTerminadoPendingTaskMessage genera título y cuerpo legibles sin UUIDs", () => {
    const msg = buildTerminadoPendingTaskMessage({
        procesoId: "11111111-1111-4111-8111-111111111111",
        circuitoId: "22222222-2222-4222-8222-222222222222",
        zoneName: "MECÁNICA",
        boxName: "Box 3",
        actorNombre: "JPEREZ",
        tractorPlate: "AG 088 KS",
        semiPlate: "LEM 785",
    });

    assert.equal(msg.title, "Terminado en MECÁNICA · AG 088 KS / LEM 785");
    assert.match(msg.body, /Cerró JPEREZ · Box 3/);
    assert.match(msg.body, /Tenés una tarea pendiente/);
    assert.equal(msg.procesoId, "11111111-1111-4111-8111-111111111111");
    assert.equal(UUID_RE.test(msg.title), false, "El título no debe exponer UUIDs");
    assert.equal(UUID_RE.test(msg.body), false, "El cuerpo no debe exponer UUIDs");
    assert.equal(msg.mobile.title, "AG 088 KS · Terminado");
    assert.ok(msg.mobile.title.length <= 40);
    assert.equal(msg.mobile.text, "Tu tarea sigue pendiente · Tocá para marcarla");
    assert.equal(msg.mobile.text.includes(" | "), false);
    assert.equal(UUID_RE.test(msg.mobile.title), false);
    assert.equal(UUID_RE.test(msg.mobile.text), false);
    assert.deepEqual(msg.mobile.lines, ["MECÁNICA · cerró JPEREZ (Box 3)"]);
});

test("notifyTerminadoPendingEncargados omite envío limpiamente cuando no hay co-encargados pendientes", async () => {
    const res = await notifyTerminadoPendingEncargados([], { tractorPlate: "AA 111 BB" });
    assert.equal(res.sent, 0);
    assert.equal(res.skipped, true);
});

test("consolidateFinalizarIntervencionesTx cierra tarea propia y notifica solo a co-encargados pendientes", async () => {
    const circuitoId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const zoneId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const encA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const encB = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const ivA = "11111111-aaaa-4111-8111-111111111111";
    const ivB = "22222222-bbbb-4222-8222-222222222222";

    let callIdx = 0;
    const fakeTx = {
        execute: async () => {
            callIdx++;
            if (callIdx === 1) return { rows: [{ id: ivA }] }; // UPDATE tarea propia encA
            if (callIdx === 2) return { rows: [] }; // UPDATE genéricas (encargado_id IS NULL)
            if (callIdx === 3) return { rows: [{ id: ivB, encargado_id: encB }] }; // SELECT pendientes restantes
            if (callIdx === 4) return { rows: [{ max_ord: 2 }] }; // SELECT max_ord
            return { rows: [] }; // UPDATE orden = nextOrden
        },
    };

    const res = await hotRamBaseService.consolidateFinalizarIntervencionesTx(fakeTx, {
        circuitoId,
        alcance: "CONJUNTO",
        zoneId,
        actorMeta: { id: encA, rol: "encargado_zona", nombre_usuario: "ENCA" },
        completarMiTarea: true,
    });

    assert.equal(res.completedOwnIntervencionId, ivA);
    assert.deepEqual(res.notifyEncargadoIds, [encB]);
    assert.deepEqual(res.pendingTasksByEncargado, { [encB]: ivB });
    assert.equal(callIdx, 5, "Debe reordenar al final solo cuando queda al menos 1 pendiente");
});

test("consolidateFinalizarIntervencionesTx evita re-encolar PREASIGNADO si no quedan tareas abiertas", async () => {
    const circuitoId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const zoneId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const encA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const ivA = "11111111-aaaa-4111-8111-111111111111";

    let callIdx = 0;
    const fakeTx = {
        execute: async () => {
            callIdx++;
            if (callIdx === 1) return { rows: [{ id: ivA }] }; // UPDATE tarea propia encA
            if (callIdx === 2) return { rows: [] }; // UPDATE genéricas
            if (callIdx === 3) return { rows: [] }; // 0 pendientes restantes
            throw new Error("No debe ejecutar reordenamiento cuando 0 tareas quedan abiertas");
        },
    };

    const res = await hotRamBaseService.consolidateFinalizarIntervencionesTx(fakeTx, {
        circuitoId,
        alcance: "CONJUNTO",
        zoneId,
        actorMeta: { id: encA, rol: "encargado_zona", nombre_usuario: "ENCA" },
        completarMiTarea: true,
    });

    assert.equal(res.completedOwnIntervencionId, ivA);
    assert.deepEqual(res.notifyEncargadoIds, []);
    assert.deepEqual(res.pendingTasksByEncargado, {});
    assert.equal(callIdx, 3);
});

test("consolidateFinalizarIntervencionesTx con operario J3 no cierra tareas de encargados y notifica a todos los J2 pendientes", async () => {
    const circuitoId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const zoneId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const operarioId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const encA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const encB = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const ivA = "11111111-aaaa-4111-8111-111111111111";
    const ivB = "22222222-bbbb-4222-8222-222222222222";

    let callIdx = 0;
    const fakeTx = {
        execute: async () => {
            callIdx++;
            if (callIdx === 1) return { rows: [] }; // UPDATE genéricas (salta UPDATE tarea propia porque es operario)
            if (callIdx === 2) {
                return {
                    rows: [
                        { id: ivA, encargado_id: encA },
                        { id: ivB, encargado_id: encB },
                    ],
                };
            }
            if (callIdx === 3) return { rows: [{ max_ord: 1 }] };
            return { rows: [] };
        },
    };

    const res = await hotRamBaseService.consolidateFinalizarIntervencionesTx(fakeTx, {
        circuitoId,
        alcance: "CONJUNTO",
        zoneId,
        actorMeta: { id: operarioId, rol: "operario", nombre_usuario: "OP1" },
        completarMiTarea: true,
    });

    assert.equal(res.completedOwnIntervencionId, null);
    assert.deepEqual(res.notifyEncargadoIds, [encA, encB]);
    assert.deepEqual(res.pendingTasksByEncargado, { [encA]: ivA, [encB]: ivB });
});

test("PATCH /api/planeacion/procesos/:id valida tipo booleano de completarMiTarea (400 si es inválido)", async (t) => {
    const app = express();
    app.use(express.json());
    const fakeIo = { emit: () => {} };
    app.use("/api/planeacion", createPlaneacionRouter(fakeIo));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const badRes = await fetch(
        `${baseUrl}/api/planeacion/procesos/11111111-1111-4111-8111-111111111111`,
        {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "FINALIZAR", completarMiTarea: "si" }),
        }
    );
    assert.equal(badRes.status, 400);

    const badEstUuidRes = await fetch(
        `${baseUrl}/api/planeacion/procesos/11111111-1111-4111-8111-111111111111`,
        {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "FINALIZAR", estacionamientoId: "no-es-uuid" }),
        }
    );
    assert.equal(badEstUuidRes.status, 400);

    const estWithoutFinalizarRes = await fetch(
        `${baseUrl}/api/planeacion/procesos/11111111-1111-4111-8111-111111111111`,
        {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                action: "INICIAR",
                estacionamientoId: "22222222-2222-4222-8222-222222222222",
            }),
        }
    );
    assert.equal(estWithoutFinalizarRes.status, 400);

    const loSacoUnauthRes = await fetch(
        `${baseUrl}/api/planeacion/procesos/11111111-1111-4111-8111-111111111111`,
        {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                action: "FINALIZAR",
                estacionamientoId: "22222222-2222-4222-8222-222222222222",
                completarMiTarea: true,
            }),
        }
    );
    assert.equal(loSacoUnauthRes.status, 401);

    // Ruta legacy eliminada /qr/salida devuelve 404
    const removedQrSalida = await fetch(`${baseUrl}/api/planeacion/qr/salida`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dominioTractor: "AG088KS", completarMiTarea: true }),
    });
    assert.equal(removedQrSalida.status, 404);

    // Rutas eliminadas de asignación de operarios J3 devuelven 404
    const removedAssignRes = await fetch(
        `${baseUrl}/api/planeacion/taller/operarios/11111111-1111-4111-8111-111111111111/box`,
        {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ boxId: null }),
        }
    );
    assert.equal(removedAssignRes.status, 404);

    const removedDelOpRes = await fetch(
        `${baseUrl}/api/planeacion/procesos/11111111-1111-4111-8111-111111111111/usuarios/22222222-2222-4222-8222-222222222222`,
        { method: "DELETE" }
    );
    assert.equal(removedDelOpRes.status, 404);
});

test("buildTallerZoneMaps omite operarios en boxes y sin_box (poda C1 sin asignación J3)", () => {
    const zoneId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const boxId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const maps = hotRamBaseService.buildTallerZoneMaps(
        {
            zones: [{ id: zoneId, zone_name: "TALLER" }],
            boxes: [{ id: boxId, zone_id: zoneId, box_name: "Box 01", permite_adentro: true, permite_afuera: true }],
            usuarios: [{ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", nombre_usuario: "op1", rol: "operario", zone_id: zoneId, box_id: boxId }],
        },
        []
    );
    const zoneMap = maps.get(zoneId);
    assert.ok(zoneMap);
    assert.equal("operarios" in zoneMap.boxes[0], false);
    assert.equal("operarios" in zoneMap.sin_box, false);
});

test("isCardReadyForQrHandoff habilita entrega QR solo si el 100% de checkboxes asignados están tildados", () => {
    assert.equal(hotRamBaseService.isCardReadyForQrHandoff({ asignaciones_zona: [] }), false);
    assert.equal(
        hotRamBaseService.isCardReadyForQrHandoff({
            asignaciones_zona: [{ encargado_id: "u1", estado: "EN_CURSO", termino_at: null }],
        }),
        false
    );
    assert.equal(
        hotRamBaseService.isCardReadyForQrHandoff({
            asignaciones_zona: [
                { encargado_id: "u1", estado: "TERMINADO", termino_at: "2026-12-17T12:00:00Z" },
                { encargado_id: "u2", estado: "EN_CURSO", termino_at: null },
            ],
        }),
        false
    );
    assert.equal(
        hotRamBaseService.isCardReadyForQrHandoff({
            asignaciones_zona: [
                { encargado_id: "u1", estado: "TERMINADO", termino_at: "2026-12-17T12:00:00Z" },
                { encargado_id: "u2", estado: "TERMINADO", termino_at: "2026-12-17T12:05:00Z" },
            ],
        }),
        true
    );
});
