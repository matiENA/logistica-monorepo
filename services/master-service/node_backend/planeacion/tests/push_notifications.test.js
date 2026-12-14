"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const {
    buildAssignmentNotificationMessage,
    notifyAssignedEncargados,
} = require("../services/pushNotificationService.js");
const { createPlaneacionRouter } = require("../routes/planeacionRoutes.js");
const { signSessionToken } = require("../services/sessionTokenService.js");

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

test("buildAssignmentNotificationMessage formatea patentes, ubicación, última intervención y nota sin UUIDs", () => {
    const msg = buildAssignmentNotificationMessage({
        holdId: "11111111-1111-4111-8111-111111111111",
        circuitoId: "22222222-2222-4222-8222-222222222222",
        tractorPlate: "AG 088 KS",
        semiPlate: "LEM 785",
        enProcesoActivo: true,
        ubicacionActualZone: "LAVADERO",
        ubicacionActualBox: "Box 2",
        salidaOrigenZone: "GOMERÍA",
        salidaOrigenBox: "Box 1",
        salidaPreviaAt: "2026-12-14T15:30:00.000Z",
        salidaOrigenResponsable: "JPEREZ",
        notaPlanificacion: "Revisar freno trasero izquierdo antes de salir",
    });

    assert.equal(msg.title, "Nueva asignación · AG 088 KS / LEM 785");
    assert.match(msg.body, /En LAVADERO \/ Box 2/);
    assert.match(msg.body, /Últ\.: GOMERÍA \/ Box 1 · 12:30 14\/12 · JPEREZ/);
    assert.match(msg.body, /Revisar freno trasero izquierdo antes de salir/);
    assert.equal(UUID_RE.test(msg.title), false, "El título no debe exponer UUIDs");
    assert.equal(UUID_RE.test(msg.body), false, "El cuerpo no debe exponer UUIDs");
    assert.equal(msg.mobile.title, "AG 088 KS · Nueva asignación");
    assert.ok(msg.mobile.title.length <= 40);
    assert.equal(msg.mobile.text, "En LAVADERO / Box 2");
    assert.equal(msg.mobile.text.includes(" | "), false);
    assert.equal(UUID_RE.test(msg.mobile.title), false);
    assert.equal(UUID_RE.test(msg.mobile.text), false);
    assert.deepEqual(msg.mobile.lines, [
        "Últ.: GOMERÍA / Box 1 · 12:30 14/12",
        "Nota: Revisar freno trasero izquierdo antes de salir",
    ]);
});

test("buildAssignmentNotificationMessage muestra 'Libre para traer' cuando la unidad no está activa en otra zona", () => {
    const msg = buildAssignmentNotificationMessage({
        tractorPlate: "AF 123 CD",
        enProcesoActivo: false,
    });
    assert.equal(msg.title, "Nueva asignación · AF 123 CD");
    assert.equal(msg.body, "Libre para traer");
    assert.equal(msg.mobile.title, "AF 123 CD · Nueva asignación");
    assert.ok(msg.mobile.title.length <= 40);
    assert.equal(msg.mobile.text, "Libre para traer");
    assert.deepEqual(msg.mobile.lines, []);
});

test("notifyAssignedEncargados omite envío limpiamente cuando no hay encargados nuevos", async () => {
    const res = await notifyAssignedEncargados([], { tractorPlate: "AA 111 BB" });
    assert.equal(res.sent, 0);
    assert.equal(res.skipped, true);
});

test("POST /api/planeacion/push/register y /unregister exigen sesión encargada J2 autenticada", async (t) => {
    const app = express();
    app.use(express.json());
    const fakeIo = { emit: () => {} };
    app.use("/api/planeacion", createPlaneacionRouter(fakeIo));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Sin token -> 401
    for (const ep of ["/api/planeacion/push/register", "/api/planeacion/push/unregister"]) {
        const res = await fetch(`${baseUrl}${ep}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fcmToken: "test-fcm-token-1234567890" }),
        });
        assert.equal(res.status, 401, `Expected 401 on unauthenticated ${ep}`);
    }

    // Token de coordinación (no taller/encargado) -> 401
    const coordToken = signSessionToken("33333333-3333-4333-8333-333333333333", "coordinacion", 60);
    const coordRes = await fetch(`${baseUrl}/api/planeacion/push/register`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${coordToken}`,
        },
        body: JSON.stringify({ fcmToken: "test-fcm-token-1234567890" }),
    });
    assert.equal(coordRes.status, 401);
});
