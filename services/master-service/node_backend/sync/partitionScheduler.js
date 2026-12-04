/**
 * sync/partitionScheduler.js — Orquestador Unificado de Particiones en Render
 *
 * Centraliza los 3 bloques de sincronización con:
 * - Mutex por bloque/partición (evita solapamientos y protege el pool de 5 conexiones PG)
 * - Sin timeout artificial (cada proceso tarda lo que necesite hasta completar)
 * - Bloque A (Catálogo y Flota: P1-4, P13, P15): 1 vez al día (06:00 AR) + reintentos exponenciales
 *   y reintento diferido a los 30 min ante fallo (máx. 2 ciclos de recuperación diarios).
 * - Bloque B (Operativa Diaria: P5, P6, P7): P6 cada 5m, P5 cada 15m, P7 cada 30m.
 * - Bloque C (Docs & Obs: P10, P11, P12): Polling cada 5m (06:00–22:00 AR) / 15m (noche)
 *   con SHA-256 Hash Gate en RAM (0 queries DB si sin cambios, 0 GAS).
 */

const { getFechaArgentina } = require('../utils/shared');
const { sincronizarCatalogoFlotaDiario } = require('./catalogoFlotaSync');
const { sincronizarDocsYObservaciones, getHashState } = require('./documentacionObsSync');

const runningLocks = new Set();
const state = {
    startedAt: null,
    dailyHourAr: parseInt(process.env.CATALOGO_DAILY_HOUR || '6', 10),
    lastDailyDateAr: null,
    dailyDeferredRetriesToday: 0,
    jobs: {}
};

function getArDateKey(d = null) {
    const ar = d || getFechaArgentina();
    const y = ar.getFullYear();
    const m = String(ar.getMonth() + 1).padStart(2, '0');
    const day = String(ar.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

/**
 * Ejecuta un job protegido por mutex, sin timeout artificial.
 */
async function runWithMutex(jobKey, fn) {
    if (runningLocks.has(jobKey)) {
        console.log(`⏭️ [Scheduler] '${jobKey}' ya está en ejecución; se omite solapamiento.`);
        return { skipped: true, reason: 'already_running' };
    }
    runningLocks.add(jobKey);
    const startedAt = new Date().toISOString();
    state.jobs[jobKey] = {
        ...(state.jobs[jobKey] || {}),
        running: true,
        lastStart: startedAt
    };

    try {
        const result = await fn();
        state.jobs[jobKey] = {
            running: false,
            lastStart: startedAt,
            lastEnd: new Date().toISOString(),
            lastSuccess: result?.success !== false,
            lastError: result?.success === false ? (result?.error || JSON.stringify(result?.fallidas || 'partial_failure')) : null,
            lastSummary: result
        };
        return result;
    } catch (err) {
        console.error(`❌ [Scheduler] Error en '${jobKey}':`, err.message);
        state.jobs[jobKey] = {
            running: false,
            lastStart: startedAt,
            lastEnd: new Date().toISOString(),
            lastSuccess: false,
            lastError: err.message
        };
        return { success: false, error: err.message };
    } finally {
        runningLocks.delete(jobKey);
    }
}

function getDocsIntervalMs() {
    const hr = getFechaArgentina().getHours();
    const dayMin = parseInt(process.env.DOCS_POLL_DAY_MIN || '5', 10);
    const nightMin = parseInt(process.env.DOCS_POLL_NIGHT_MIN || '15', 10);
    return (hr >= 6 && hr < 22 ? dayMin : nightMin) * 60 * 1000;
}

function iniciarPartitionScheduler(cacheDatosGlobales, io, ioDash) {
    const enabled = process.env.ENABLE_PARTICIONES_SYNC !== 'false';
    if (!enabled) {
        console.log('⚡ [Scheduler] Auto-Sync de Particiones deshabilitado (ENABLE_PARTICIONES_SYNC=false).');
        return;
    }

    state.startedAt = new Date().toISOString();
    console.log(
        `🚀 [Scheduler] Activado (sin timeout artificial) | ` +
        `Operativa: P6 5m / P5 15m / P7 30m | ` +
        `Catálogo P1-4,13,15: Diario ${String(state.dailyHourAr).padStart(2, '0')}:00 AR + retries | ` +
        `Docs P10-12: Hash-Gate 5m día / 15m noche`
    );

    // =========================================================================
    // BLOQUE B: OPERATIVA DIARIA (P6 cada 5m, P5 cada 15m, P7 cada 30m)
    // =========================================================================
    setTimeout(() => {
        const runP6 = () => runWithMutex('P6_MOVIMIENTOS', async () => {
            const { sincronizarMovimientosDesdeSheets } = require('../routes/movimientos');
            return await sincronizarMovimientosDesdeSheets(cacheDatosGlobales, io, ioDash);
        });
        runP6();
        setInterval(runP6, 5 * 60 * 1000);
    }, 15 * 1000);

    setTimeout(() => {
        const runP5 = () => runWithMutex('P5_DIAGRAMAS', async () => {
            const { sincronizarVentanaDiagramasDesdeSheets } = require('../routes/diagramasSync');
            return await sincronizarVentanaDiagramasDesdeSheets(cacheDatosGlobales, io, ioDash);
        });
        runP5();
        setInterval(runP5, 15 * 60 * 1000);
    }, 30 * 1000);

    setTimeout(() => {
        const runP7 = () => runWithMutex('P7_KM', async () => {
            const { sincronizarKmDesdeSheets } = require('../routes/kmSync');
            return await sincronizarKmDesdeSheets(cacheDatosGlobales, io, ioDash);
        });
        runP7();
        setInterval(runP7, 30 * 60 * 1000);
    }, 45 * 1000);

    // =========================================================================
    // BLOQUE C: DOCS & OBSERVACIONES (P10, P11, P12) — SHA-256 Hash Gate en RAM
    // =========================================================================
    const scheduleNextDocsPoll = () => {
        const waitMs = getDocsIntervalMs();
        setTimeout(async () => {
            await runWithMutex('P10_12_DOCS_OBS', () => sincronizarDocsYObservaciones({ force: false }));
            scheduleNextDocsPoll();
        }, waitMs);
    };

    setTimeout(async () => {
        await runWithMutex('P10_12_DOCS_OBS', () => sincronizarDocsYObservaciones({ force: false }));
        scheduleNextDocsPoll();
    }, 60 * 1000); // Primer barrido a los 60s tras el arranque

    // =========================================================================
    // BLOQUE A: CATÁLOGO, FLOTA Y HUMAND (P1-4, P13, P15) — 1x/día + Retries
    // =========================================================================
    const runDailyCatalogo = async (isDeferredRetry = false) => {
        const res = await runWithMutex('P1_4_13_15_CATALOGO_DIARIO', () => sincronizarCatalogoFlotaDiario());
        if (res && res.success === false && !res.skipped) {
            if (state.dailyDeferredRetriesToday < 2) {
                state.dailyDeferredRetriesToday++;
                console.warn(
                    `🔁 [Scheduler] Catálogo diario con fallos parciales. ` +
                    `Programando reintento diferido #${state.dailyDeferredRetriesToday}/2 en 30 minutos...`
                );
                setTimeout(() => runDailyCatalogo(true), 30 * 60 * 1000);
            } else {
                console.error('❌ [Scheduler] Catálogo diario agotó los 2 reintentos diferidos de hoy.');
            }
        } else if (res && res.success === true && isDeferredRetry) {
            console.log('✅ [Scheduler] Reintento diferido de Catálogo Diario completado con éxito.');
        }
    };

    // Chequeo liviano cada 60s para disparar exactamente 1 vez al día a la hora AR configurada
    setInterval(() => {
        const nowAr = getFechaArgentina();
        const todayKey = getArDateKey(nowAr);
        if (nowAr.getHours() >= state.dailyHourAr && state.lastDailyDateAr !== todayKey) {
            state.lastDailyDateAr = todayKey;
            state.dailyDeferredRetriesToday = 0;
            runDailyCatalogo(false);
        }
    }, 60 * 1000);
}

function getSchedulerStatus() {
    return {
        startedAt: state.startedAt,
        nowArgentina: getFechaArgentina().toISOString(),
        dailyHourAr: state.dailyHourAr,
        lastDailyDateAr: state.lastDailyDateAr,
        dailyDeferredRetriesToday: state.dailyDeferredRetriesToday,
        activeLocks: Array.from(runningLocks),
        docsHashGate: getHashState(),
        jobs: state.jobs
    };
}

module.exports = {
    iniciarPartitionScheduler,
    runWithMutex,
    getSchedulerStatus
};
