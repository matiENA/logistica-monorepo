/**
 * routes/syncDispatcher.js
 * Orquestador unificado de sincronizaciones Google Sheets -> Supabase por partición.
 */

const express = require('express');
const { requireSyncTokenIfConfigured } = require('../middleware/requireAuth');

module.exports = function createSyncDispatcherRouter(cacheDatosGlobales, io, ioDash) {
    const router = express.Router();

    // Estado observable del Scheduler y configuración activa de Sheets
    router.get('/api/sync/status', (req, res) => {
        try {
            const { getSchedulerStatus } = require('../sync/partitionScheduler');
            const { getSheetConfig, getActiveMovimientosConfig } = require('../utils/sheetsConfig');
            res.json({
                success: true,
                scheduler: getSchedulerStatus(),
                sheetsActivas: {
                    movimientos: getActiveMovimientosConfig(),
                    anual: getSheetConfig().anual,
                    permanente: getSheetConfig().permanente
                }
            });
        } catch (e) {
            res.status(500).json({ success: false, error: e.message });
        }
    });

    // Endpoint unificado /sync o /api/sync para disparos manuales/externos (compatible con n8n)
    router.all(['/sync', '/api/sync', '/api/sync/all'], requireSyncTokenIfConfigured, async (req, res) => {
        if (typeof req.setTimeout === 'function') req.setTimeout(0);
        if (typeof res.setTimeout === 'function') res.setTimeout(0);

        try {
            const p = String(req.query?.p || req.body?.particion || req.query?.particion || 'operativa').toLowerCase();
            const isAsync = String(req.query?.async || req.body?.async || 'false').toLowerCase() === 'true';
            const force = String(req.query?.force || req.body?.force || 'false').toLowerCase() === 'true';
            const { runWithMutex } = require('../sync/partitionScheduler');

            const ejecutar = async () => {
                const { sincronizarMovimientosDesdeSheets } = require('./movimientos');
                const { sincronizarDiagramasDesdeSheets, sincronizarVentanaDiagramasDesdeSheets } = require('./diagramasSync');
                const { sincronizarKmDesdeSheets } = require('./kmSync');
                const {
                    sincronizarChoferes,
                    sincronizarTractores,
                    sincronizarSemis,
                    sincronizarUnidades,
                    sincronizarVencimientosFlota,
                    sincronizarHumandPendientes,
                    sincronizarCatalogoFlotaDiario
                } = require('../sync/catalogoFlotaSync');
                const {
                    sincronizarVencimientosConductores,
                    sincronizarControlPeriodicos,
                    sincronizarObservacionesConductores,
                    sincronizarDocsYObservaciones
                } = require('../sync/documentacionObsSync');

                const resultados = {};
                const reqMesTab = req.body?.mesTab || req.query?.mesTab;
                const reqAnio = req.body?.anio || req.query?.anio;

                if (p === '1' || p === 'choferes') {
                    resultados.particion_1 = await runWithMutex('P1_CHOFERES', sincronizarChoferes);
                } else if (p === '2' || p === 'tractores') {
                    resultados.particion_2 = await runWithMutex('P2_TRACTORES', () => sincronizarTractores());
                } else if (p === '3' || p === 'semis') {
                    resultados.particion_3 = await runWithMutex('P3_SEMIS', () => sincronizarSemis());
                } else if (p === '4' || p === 'unidades') {
                    resultados.particion_4 = await runWithMutex('P4_UNIDADES', () => sincronizarUnidades());
                } else if (p === '13' || p === 'vencimientos_flota') {
                    resultados.particion_13 = await runWithMutex('P13_VENCIMIENTOS_FLOTA', sincronizarVencimientosFlota);
                } else if (p === '15' || p === 'humand') {
                    resultados.particion_15 = await runWithMutex('P15_HUMAND', sincronizarHumandPendientes);
                } else if (p === 'catalogo' || p === 'diario' || p === '1-4') {
                    return await runWithMutex('P1_4_13_15_CATALOGO_DIARIO', () => sincronizarCatalogoFlotaDiario());
                } else if (p === '10' || p === 'vencimientos') {
                    resultados.particion_10 = await runWithMutex('P10_VENCIMIENTOS', () => sincronizarVencimientosConductores({ force }));
                } else if (p === '11' || p === 'periodicos') {
                    resultados.particion_11 = await runWithMutex('P11_PERIODICOS', () => sincronizarControlPeriodicos({ force }));
                } else if (p === '12' || p === 'observaciones') {
                    resultados.particion_12 = await runWithMutex('P12_OBSERVACIONES', () => sincronizarObservacionesConductores({ force }));
                } else if (p === 'docs' || p === '10-12') {
                    return await runWithMutex('P10_12_DOCS_OBS', () => sincronizarDocsYObservaciones({ force }));
                } else if (p === '5' || p === 'diagramas') {
                    resultados.particion_5 = await runWithMutex('P5_DIAGRAMAS', () =>
                        reqMesTab
                            ? sincronizarDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash, reqMesTab, reqAnio)
                            : sincronizarVentanaDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash)
                    );
                } else if (p === '7' || p === 'km') {
                    resultados.particion_7 = await runWithMutex('P7_KM', () => sincronizarKmDesdeSheets(cacheDatosGlobales, io, ioDash));
                } else if (p === '6' || p === 'movimientos') {
                    resultados.particion_6 = await runWithMutex('P6_MOVIMIENTOS', () =>
                        sincronizarMovimientosDesdeSheets(cacheDatosGlobales, io, ioDash, req.body?.dia || req.query?.dia)
                    );
                } else {
                    resultados.particion_6 = await runWithMutex('P6_MOVIMIENTOS', () =>
                        sincronizarMovimientosDesdeSheets(cacheDatosGlobales, io, ioDash, req.body?.dia || req.query?.dia)
                    );
                    resultados.particion_5 = await runWithMutex('P5_DIAGRAMAS', () =>
                        reqMesTab
                            ? sincronizarDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash, reqMesTab, reqAnio)
                            : sincronizarVentanaDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash)
                    );
                    resultados.particion_7 = await runWithMutex('P7_KM', () => sincronizarKmDesdeSheets(cacheDatosGlobales, io, ioDash));
                }
                return { resultados };
            };

            if (isAsync) {
                ejecutar().catch(err => console.error(`❌ Error en /sync async (${p}):`, err.message));
                return res.status(202).json({
                    success: true,
                    accepted: true,
                    modo: p,
                    message: 'Sincronización iniciada en segundo plano sin timeout. Consultar GET /api/sync/status'
                });
            }

            const out = await ejecutar();
            return res.json({
                success: true,
                timestamp: new Date().toISOString(),
                modo: p,
                ...out
            });
        } catch (e) {
            console.error('❌ Error en endpoint /sync:', e);
            return res.status(500).json({ success: false, error: e.message });
        }
    });

    return router;
};
