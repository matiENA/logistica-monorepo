"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    buildCoEncargadoMovedMessage,
    notifyCoEncargadosUnitMoved,
} = require("../services/pushNotificationService.js");
const { hotRamBaseService } = require("../services/hotRamBaseService.js");

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

test("buildCoEncargadoMovedMessage para INICIO muestra patente y ubicacion en Box sin UUIDs ni otros usuarios", () => {
    const msg = buildCoEncargadoMovedMessage({
        procesoId: "11111111-1111-4111-8111-111111111111",
        circuitoId: "22222222-2222-4222-8222-222222222222",
        zoneName: "TALLER",
        boxId: "33333333-3333-4333-8333-333333333333",
        boxName: "Box 14",
        estado: "adentro",
        stage: "INICIO",
        tractorPlate: "AG 088 KS",
        semiPlate: "LEM 785",
    });

    assert.equal(msg.title, "AG 088 KS / LEM 785 · Box 14 · Adentro");
    assert.equal(msg.body, "En Box 14 · Adentro (TALLER) · Tenés una tarea pendiente");
    assert.equal(msg.stage, "INICIO");
    assert.equal(UUID_RE.test(msg.title), false);
    assert.equal(UUID_RE.test(msg.body), false);
    assert.equal(msg.mobile.title, "AG 088 KS · Box 14 Adentro");
    assert.ok(msg.mobile.title.length <= 40);
    assert.equal(msg.mobile.text, "Tu tarea sigue pendiente");
    assert.equal(msg.mobile.text.includes(" | "), false);
    assert.equal(UUID_RE.test(msg.mobile.title), false);
    assert.equal(UUID_RE.test(msg.mobile.text), false);
    assert.deepEqual(msg.mobile.lines, ["Zona: TALLER"]);
});

test("buildCoEncargadoMovedMessage para LLEGADA muestra En Zona sin UUIDs", () => {
    const msg = buildCoEncargadoMovedMessage({
        procesoId: "11111111-1111-4111-8111-111111111111",
        circuitoId: "22222222-2222-4222-8222-222222222222",
        zoneName: "TALLER",
        stage: "LLEGADA",
        tractorPlate: "AF 901 BC",
    });

    assert.equal(msg.title, "AF 901 BC · En Zona");
    assert.equal(msg.body, "En Zona (TALLER) · Tenés una tarea pendiente");
    assert.equal(msg.stage, "LLEGADA");
    assert.equal(UUID_RE.test(msg.title), false);
    assert.equal(UUID_RE.test(msg.body), false);
    assert.equal(msg.mobile.title, "AF 901 BC · En Zona");
    assert.ok(msg.mobile.title.length <= 40);
    assert.equal(msg.mobile.text, "Tu tarea sigue pendiente");
    assert.equal(msg.mobile.text.includes(" | "), false);
    assert.deepEqual(msg.mobile.lines, ["Zona: TALLER"]);
});

test("notifyCoEncargadosUnitMoved omite envio cuando no hay co-encargados pendientes", async () => {
    const res = await notifyCoEncargadosUnitMoved([], {
        tractorPlate: "AG 088 KS",
        stage: "INICIO",
        boxName: "Box 14",
    });
    assert.equal(res.sent, 0);
    assert.equal(res.skipped, true);
});

test("collectPendingCoEncargadosTx excluye al actor que movio la unidad y conserva co-encargados abiertos", async () => {
    const encA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const encB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const encC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    const fakeTx = {
        execute: async () => ({
            rows: [
                { encargado_id: encA },
                { encargado_id: encB },
                { encargado_id: encC },
            ],
        }),
    };

    const result = await hotRamBaseService.collectPendingCoEncargadosTx(fakeTx, {
        circuitoId: "11111111-1111-4111-8111-111111111111",
        alcance: "CONJUNTO",
        zoneId: "22222222-2222-4222-8222-222222222222",
        excludeUserId: encA,
    });

    assert.deepEqual(result, [encB, encC]);
});
