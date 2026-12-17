"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { hotRamBaseService } = require("../services/hotRamBaseService.js");

test("resolveDominioTractorForQr reconoce TERMINADO_OTRA_ZONA sin duplicar card física en activos", async () => {
    const circId = "dfc0b4c0-946e-4d91-8826-c61905ceebb3";
    const tractorId = "09bd7d61-37e0-44fa-8fcd-a0932e56825c";
    const zoneLavadero = "e4868d06-4a87-4f49-a1fc-2f05cde72245";
    const zoneMotores = "31c54f36-feee-496a-9c47-251cea3365bc";
    const ivMotores = "6989cf49-d0c9-48ea-acb2-8297c5d47fb5";

    const origGetBoard = hotRamBaseService.getBoardSnapshot;
    const origEnsureIndex = hotRamBaseService.ensureRuntimeIndex;

    const fakeSnapshot = {
        activos: [
            {
                proceso_id: "7a2ed65b-ddc9-4c2c-bd4f-d2b011eb4f50",
                circuito_id: circId,
                zone_id: zoneLavadero,
                zone_name: "Lavadero",
                inicio_at: null,
                salida_at: null,
            },
        ],
        holds: [],
        circuitos_abiertos: [
            {
                circuito_id: circId,
                tractor_id: tractorId,
                semi_id: null,
                tractor_n: null,
                semi_n: null,
                ingreso_at: "2026-12-15T21:59:33.653Z",
            },
        ],
        circuitos_timelines: {
            [circId]: [
                {
                    proceso_id: "7a2ed65b-ddc9-4c2c-bd4f-d2b011eb4f50",
                    alcance: "CONJUNTO",
                    zone_id: zoneLavadero,
                    zone_name: "Lavadero",
                    status: "EN_CURSO",
                    orden: null,
                    pendiente_at: "2026-12-15T22:05:33.653Z",
                },
                {
                    proceso_id: ivMotores,
                    alcance: "CONJUNTO",
                    zone_id: zoneMotores,
                    zone_name: "Motores",
                    status: "TERMINADO_OTRA_ZONA",
                    orden: 2,
                    pendiente_at: "2026-12-15T21:59:33.653Z",
                    termino_at: "2026-12-17T11:16:42.795Z",
                    encargado_nombre: "encargado_prueba",
                },
            ],
        },
        catalog: {
            zones: [
                { id: zoneLavadero, zone_name: "Lavadero" },
                { id: zoneMotores, zone_name: "Motores" },
            ],
            estacionamientos: [],
        },
    };

    const fakeIndex = {
        tractorIdByDominio: new Map([["AI626PP", tractorId]]),
        tractoresMap: new Map([[tractorId, "AI626PP"]]),
        unidadByTractor: new Map(),
        semisMap: new Map(),
        zonesMap: new Map([
            [zoneLavadero, "Lavadero"],
            [zoneMotores, "Motores"],
        ]),
    };

    try {
        hotRamBaseService.getBoardSnapshot = async () => fakeSnapshot;
        hotRamBaseService.ensureRuntimeIndex = async () => ({ index: fakeIndex });

        const qrMotores = await hotRamBaseService.resolveDominioTractorForQr("AI 626 PP", zoneMotores);
        assert.equal(qrMotores.found, true);
        assert.equal(qrMotores.mi_zona.estado_en_zona, "TERMINADO_OTRA_ZONA");
        assert.equal(qrMotores.mi_zona.en_otra_zona, "Lavadero");
        assert.equal(qrMotores.mi_zona.encargado_nombre, "encargado_prueba");
        assert.equal(qrMotores.mi_zona.termino_at, "2026-12-17T11:16:42.795Z");
    } finally {
        hotRamBaseService.getBoardSnapshot = origGetBoard;
        hotRamBaseService.ensureRuntimeIndex = origEnsureIndex;
    }
});
