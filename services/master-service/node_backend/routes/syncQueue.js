/**
 * backend/routes/syncQueue.js
 * Router integrado en eor-backend para consumo de public.eor_sync_queue hacia Google Sheets
 * Incluye flush reactivo inmediato post-mutación + respaldo periódico cada 90s.
 */

const express = require('express');
const { processSyncQueue } = require('../sync/syncQueueConsumer');
const { query } = require('../utils/db');
const { safeEquals, requireSyncTokenIfConfigured } = require('../middleware/requireAuth');

let isProcessing = false;
let pendingFollowUpFlush = false;
let immediateFlushTimer = null;
let lastSyncReport = {
    timestamp: null,
    totalPending: 0,
    completed: 0,
    failed: 0,
    batchRequestsSent: 0,
    egressBytes: 0,
    executionTimeMs: 0
};

async function executeSync({ batchLimit = 50, dryRun = false } = {}) {
    if (isProcessing) {
        if (!dryRun) pendingFollowUpFlush = true;
        return {
            status: 'ALREADY_RUNNING',
            message: 'Una sincronización de cola ya está en ejecución',
            lastSync: lastSyncReport
        };
    }

    isProcessing = true;
    try {
        const stats = await processSyncQueue({ batchLimit, dryRun });
        lastSyncReport = {
            timestamp: new Date().toISOString(),
            ...stats
        };
        return {
            status: 'SUCCESS',
            stats
        };
    } catch (err) {
        lastSyncReport = {
            timestamp: new Date().toISOString(),
            error: err.message
        };
        throw err;
    } finally {
        isProcessing = false;
        if (pendingFollowUpFlush) {
            pendingFollowUpFlush = false;
            triggerQueueFlushSoon(1000);
        }
    }
}

/**
 * Dispara el consumo de public.eor_sync_queue hacia Google Sheets de forma asíncrona
 * pocos milisegundos después de una mutación del frontend (sin esperar al ciclo de 90s).
 */
function triggerQueueFlushSoon(delayMs = 800) {
    if (process.env.ENABLE_QUEUE_RUNNER === 'false') return;
    if (immediateFlushTimer) return;

    immediateFlushTimer = setTimeout(async () => {
        immediateFlushTimer = null;
        if (isProcessing) {
            pendingFollowUpFlush = true;
            return;
        }
        try {
            const r = await query(
                "SELECT count(*) AS total FROM public.eor_sync_queue WHERE estado_sync = 'PENDIENTE' OR (estado_sync = 'EN_PROCESO' AND creado_el < NOW() - INTERVAL '5 minutes')"
            );
            const count = parseInt(r.rows[0]?.total || 0, 10);
            if (count > 0) {
                await executeSync({ batchLimit: 50, dryRun: false });
            }
        } catch (err) {
            console.warn('⚠️ [SyncQueue Immediate Flush] Advertencia no bloqueante:', err.message);
        }
    }, delayMs);

    if (immediateFlushTimer.unref) immediateFlushTimer.unref();
}

function createSyncQueueRouter() {
    const router = express.Router();

    // 1. GET /api/sync/queue o /api/sync/queue/status -> Estado de la cola
    router.get(['/', '/status'], async (req, res) => {
        let pendingCount = 0;
        try {
            const r = await query("SELECT count(*) AS total FROM public.eor_sync_queue WHERE estado_sync = 'PENDIENTE' OR (estado_sync = 'EN_PROCESO' AND creado_el < NOW() - INTERVAL '5 minutes')");
            pendingCount = parseInt(r.rows[0]?.total || 0, 10);
        } catch (e) {
            pendingCount = -1;
        }

        return res.status(200).json({
            app: 'eor-backend (Integrated Sync Worker)',
            pendingMutations: pendingCount,
            isProcessing,
            lastSync: lastSyncReport,
            uptimeSeconds: Math.floor(process.uptime()),
            endpoints: {
                run: 'GET|POST /api/sync/queue/run?limit=50',
                uptimerobot: '/api/sync/queue/uptimerobot',
                health: '/health'
            }
        });
    });

    // 2. GET|POST /api/sync/queue/run -> Ejecución manual o desde n8n
    router.all('/run', requireSyncTokenIfConfigured, async (req, res) => {
        const limit = parseInt(req.query.limit || req.body?.limit || 50, 10);
        const dryRun = req.query.dryRun === 'true' || req.body?.dryRun === true;

        try {
            const result = await executeSync({ batchLimit: limit, dryRun });
            return res.status(200).json({
                success: true,
                ...result
            });
        } catch (err) {
            return res.status(500).json({
                success: false,
                error: err.message
            });
        }
    });

    // 3. GET /api/sync/queue/uptimerobot -> Endpoint legacy de monitoreo (sin token hardcoded)
    router.all('/uptimerobot', async (req, res) => {
        const configuredMonitorToken = (process.env.UPTIMEROBOT_MONITOR_TOKEN || '').trim();
        const rawAuth = req.headers['authorization'] || '';
        const bearer = typeof rawAuth === 'string' && rawAuth.toLowerCase().startsWith('bearer ')
            ? rawAuth.slice(7).trim()
            : '';
        const provided = String(bearer || req.headers['x-monitor-token'] || req.query.token || '').trim();

        if (configuredMonitorToken) {
            if (!provided || !safeEquals(provided, configuredMonitorToken)) {
                return res.status(401).json({
                    ok: false,
                    code: 'MONITOR_TOKEN_INVALID',
                    error: 'Token de monitoreo inválido o ausente.'
                });
            }
            triggerQueueFlushSoon(100);
        }

        return res.status(200).json({
            ok: true,
            monitorId: 'eor-backend-uptime-v1',
            service: 'eor-backend',
            tokenValid: Boolean(configuredMonitorToken),
            message: 'Keep-alive recibido. Backend EOR activo.',
            timestamp: new Date().toISOString()
        });
    });

    // 4. Polling autónomo periódico en background (cada 90s)
    const ENABLE_QUEUE_RUNNER = process.env.ENABLE_QUEUE_RUNNER !== 'false';
    if (ENABLE_QUEUE_RUNNER) {
        const POLLING_INTERVAL_MS = 90 * 1000;
        const timer = setInterval(() => {
            triggerQueueFlushSoon(50);
        }, POLLING_INTERVAL_MS);
        if (timer.unref) timer.unref();
    } else {
        console.log('⚡ [eor-backend] Auto-Runner de sincronización Google Sheets deshabilitado (ENABLE_QUEUE_RUNNER=false).');
    }

    return router;
}

createSyncQueueRouter.triggerQueueFlushSoon = triggerQueueFlushSoon;
createSyncQueueRouter.executeSync = executeSync;

module.exports = createSyncQueueRouter;
