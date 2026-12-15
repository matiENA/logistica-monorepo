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

test("buildLiteTallerBoardPayload proyecta unidades acercandose (!inicio_at && !salida_at) al inicio de holds[] sin duplicarlas en activos[]", () => {
    const zoneId = "22222222-2222-4222-8222-222222222222";
    const mockSnapshot = {
        activos: [
            {
                proceso_id: "aaaa1111-1111-4111-8111-111111111111",
                circuito_id: "cccc1111-1111-4111-8111-111111111111",
                alcance: "CONJUNTO",
                zone_id: zoneId,
                zone_name: "TALLER",
                acercandose_zone_name: "LUBRICENTRO",
                llegada_at: "2026-12-15T10:05:00.000Z",
                inicio_at: null,
                salida_at: null,
                ubicacion_responsable: "Juan Perez",
                vista_pendiente_taller: false,
                tractor_plate: "AG 088 KS",
                notes: [],
            },
            {
                proceso_id: "aaaa2222-2222-4222-8222-222222222222",
                circuito_id: "cccc2222-2222-4222-8222-222222222222",
                alcance: "CONJUNTO",
                zone_id: zoneId,
                zone_name: "TALLER",
                acercandose_zone_name: "TALLER",
                llegada_at: "2026-12-15T10:01:00.000Z",
                inicio_at: null,
                salida_at: null,
                ubicacion_responsable: "Maria Gomez",
                vista_pendiente_taller: true,
                tractor_plate: "AF 901 BC",
                notes: [],
            },
            {
                proceso_id: "aaaa3333-3333-4333-8333-333333333333",
                circuito_id: "cccc3333-3333-4333-8333-333333333333",
                alcance: "CONJUNTO",
                zone_id: zoneId,
                zone_name: "TALLER",
                box_id: "bbbb1111-1111-4111-8111-111111111111",
                box_name: "Box 1",
                llegada_at: "2026-12-15T09:50:00.000Z",
                inicio_at: "2026-12-15T09:55:00.000Z",
                salida_at: null,
                tractor_plate: "AD 123 XY",
                notes: [],
            },
        ],
        holds: [
            {
                hold_id: "hhhh1111-1111-4111-8111-111111111111",
                circuito_id: "cccc4444-4444-4444-8444-444444444444",
                alcance: "CONJUNTO",
                zone_id: zoneId,
                zone_name: "TALLER",
                created_at: "2026-12-15T09:00:00.000Z",
                tractor_plate: "AC 555 ZZ",
                notes: [],
            },
        ],
        tallerZoneMaps: new Map(),
        circuitos_timelines: {},
        catalog: { zones: [{ id: zoneId, zone_name: "TALLER" }] },
        liteCache: new Map(),
    };

    const payload = hotRamBaseService.buildLiteTallerBoardPayload(mockSnapshot, zoneId, false);

    assert.equal(payload.activos.length, 1, "Solo el proceso con inicio_at permanece en activos[]");
    assert.equal(payload.activos[0].proceso_id, "aaaa3333-3333-4333-8333-333333333333");

    assert.equal(payload.holds.length, 3, "Las 2 unidades acercandose se unifican primero en holds[] junto al hold preasignado");
    assert.equal(payload.holds[0].hold_id, "aaaa2222-2222-4222-8222-222222222222", "Ordenado por llegada_at ascendente");
    assert.equal(payload.holds[0].ubicacion_actual_estado, "RESERVADO");
    assert.equal(payload.holds[0].acercandose_zone_name, "TALLER");
    assert.equal(payload.holds[0].ubicacion_actual_box, null);
    assert.equal(payload.holds[0].ubicacion_responsable, "Maria Gomez");

    assert.equal(payload.holds[1].hold_id, "aaaa1111-1111-4111-8111-111111111111");
    assert.equal(payload.holds[1].acercandose_zone_name, "LUBRICENTRO");
    assert.equal(payload.holds[1].ubicacion_actual_zone, "LUBRICENTRO");
    assert.equal(payload.holds[1].ubicacion_actual_box, null);
    assert.equal(payload.holds[1].ubicacion_responsable, "Juan Perez");

    assert.equal(payload.holds[2].hold_id, "hhhh1111-1111-4111-8111-111111111111", "Preasignados normales quedan detras");
});
