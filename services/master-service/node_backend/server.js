const dns = require('node:dns');
if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first');
}
const path = require('node:path');
require('dotenv').config();

const {
    assertSessionSecretConfigured,
    extractSessionFromRequest,
    verifySessionToken
} = require('./planeacion/services/sessionTokenService');

if (process.env.NODE_ENV === 'production') {
    assertSessionSecretConfigured();
}

// Manejo global de excepciones para prevenir caídas del servidor
process.on('uncaughtException', (err) => {
    if (['ECONNRESET', 'EPIPE', 'ECONNABORTED'].includes(err.code)) return;
    console.error('💥 [Backend storage_ram_db] Uncaught Exception:', err.message || err);
    if (err.stack) console.error(err.stack);
});
process.on('unhandledRejection', (reason) => {
    console.error('💥 [Backend storage_ram_db] Unhandled Rejection:', reason);
});

const express = require('express');
const compression = require('compression');
const cors = require('cors');
const http = require('node:http');
const { Server } = require('socket.io');

// ==============================================================
// 📦 MÓDULOS PROPIOS
// ==============================================================
const { fetchRango, serviceAccountAuth, ID_SPREADSHEET_MASTER } = require('./utils/shared');
const reactivityHub = require('./utils/reactivityHub');
const { cargarNovedades, iniciarArchivadorNovedadesCold, createNovedadesRouter } = require('./novedades');
const { createBajasColdRouter, iniciarAutomatizacionBajasCold } = require('./services/bajasColdAutomation');
const webhookRouter = require('./webhook');
const { iniciarCachePolling, iniciarParticionesAutoSync } = require('./cache/builder');
const { iniciarReconciliadorBajas } = require('./utils/googleSheetsSync');
const createAuthRouter = require('./routes/auth');
const createProxyRouter = require('./routes/proxy');
const createFotosRouter = require('./routes/fotos');
const createDashRouter = require('./routes/dash');
const createDiagramasRouter = require('./routes/diagramas');
const createServiciosRouter = require('./routes/servicios');
const createActivosRouter = require('./routes/activos');
const createMovimientosRouter = require('./routes/movimientos');
const createDiagramasSyncRouter = require('./routes/diagramasSync');
const createKmSyncRouter = require('./routes/kmSync');
const createKmRouter = require('./routes/km');
const createSyncDispatcherRouter = require('./routes/syncDispatcher');
const createViewsRouter = require('./routes/views');
const createSyncQueueRouter = require('./routes/syncQueue');
const createOtsSyncRouter = require('./routes/otsSync');

// ==============================================================
// 🚀 EXPRESS + SOCKET.IO
// ==============================================================
const app = express();
app.set('trust proxy', 1);
app.use(compression({
    filter: (req, res) => {
        if (req.path === '/api/events' || (req.headers.accept && req.headers.accept.includes('text/event-stream'))) {
            return false;
        }
        return compression.filter(req, res);
    }
}));
const server = http.createServer(app);

// ==============================================================
// 🛡️ CONFIGURACIÓN DE CORS (Allowlist explícita)
// ==============================================================
const dominiosPermitidos = Array.from(new Set([
    'https://diaria-operativas.onrender.com',
    'https://eor-fiii.onrender.com',
    'https://eor.onrender.com',
    'https://coordinacion-06ce.onrender.com',
    'https://taller-jdzi.onrender.com',
    'https://dash-aa1f.onrender.com',
    'https://diagramas-hp1p.onrender.com',
    'https://diagramasnode.onrender.com',
    'https://ingreso-qr.onrender.com',
    'https://coordinacion.onrender.com',
    'https://taller.onrender.com',
    'https://dash.onrender.com',
    ...(process.env.CORS_ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim().replace(/\/+$/, ''))
        .filter(Boolean)
]));

const LOCAL_DEV_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

const checkOrigin = function(origin, callback) {
    if (!origin) return callback(null, true);
    const cleanOrigin = String(origin).trim().replace(/\/+$/, '');
    if (dominiosPermitidos.includes(cleanOrigin)) {
        return callback(null, true);
    }
    if (process.env.NODE_ENV !== 'production' && LOCAL_DEV_ORIGIN_RE.test(cleanOrigin)) {
        return callback(null, true);
    }
    return callback(null, false);
};

const corsConfig = {
    origin: checkOrigin,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
        'Accept',
        'Origin',
        'Cache-Control',
        'Last-Event-ID',
        'x-user-role',
        'x-user-id',
        'X-User-Role',
        'X-User-Id',
        'x-monitor-token',
        'x-sync-token',
        'if-none-match',
        'If-None-Match',
        'x-usuario-nombre',
        'x-origen'
    ],
    exposedHeaders: ['ETag'],
    credentials: true
};

const io = new Server(server, {
    cors: corsConfig,
    transports: ['polling', 'websocket']
});

// Namespace dedicado para DASH — recibe solo novedades
const ioDash = io.of('/dash');
reactivityHub.attachSocketIo(io, ioDash);

// Namespace autenticado para Planeación (/coordinacion, /taller, /qr)
const ioPlaneacion = io.of('/planeacion');
ioPlaneacion.use((socket, next) => {
    const authToken = typeof socket.handshake?.auth?.token === 'string' ? socket.handshake.auth.token : '';
    const session =
        (authToken ? verifySessionToken(authToken) : null) ||
        extractSessionFromRequest({ headers: socket.handshake?.headers || {} });
    if (!session) {
        return next(new Error('Autenticación requerida para conectar a /planeacion.'));
    }
    socket.data.session = session;
    return next();
});

app.use(cors(corsConfig));
app.options(/(.*)/, cors(corsConfig));
app.use(express.json({ limit: '10mb' }));

// ==============================================================
// 🧠 ESTADO GLOBAL (RAM compartida)
// ==============================================================
const cacheDatosGlobales = {
    diagramas: null,
    nombresMesActual: [],
    ultimaActualizacion: null,
    novedades: []
};

// ==============================================================
// 🛣️ RUTAS
// ==============================================================

// Health check & Keep-Alive pinger
app.get(['/health', '/ping'], (req, res) => res.status(200).send('OK'));

// Stream SSE de reactividad push Zero-Quota ("Listen on Event, Fetch from View")
app.get('/api/events', reactivityHub.handleSseRequest);

// ==============================================================
// 🐍 PROXY INTERNO A PYTHON FASTAPI (/sync/* y /status)
// ==============================================================
app.use(['/sync', '/status'], (req, res, next) => {
    const pythonEndpoints = ['tracking', 'vacio', 'poll-vacio', 'unified', 'seguimiento-vacio', 'dispo', 'cordillera', 'conf-viaje', 'limpiar-vacio', 'bajas', 'all'];
    const subPath = (req.path || '').replace(/^\//, '').split('/')[0].split('?')[0];

    if (req.baseUrl === '/sync' && (!subPath || req.query?.p || req.query?.particion || !pythonEndpoints.includes(subPath))) {
        return next();
    }

    const proxyReq = http.request({
        host: '127.0.0.1',
        port: 8000,
        path: req.originalUrl,
        method: req.method,
        headers: { ...req.headers, host: '127.0.0.1:8000' }
    }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(res, { end: true });
    });
    proxyReq.on('error', (err) => {
        res.status(502).json({ error: 'Python Sync Engine no disponible en 127.0.0.1:8000', details: err.message });
    });
    req.pipe(proxyReq, { end: true });
});

// Datos principales (lectura legacy / estado)
app.get('/api/datos', (req, res) => {
    if (!cacheDatosGlobales.diagramas) {
        return res.json({
            success: true,
            fuente: 'POSTGRES_VIEWS',
            message: 'Datos servidos bajo demanda mediante vistas relacionales PostgreSQL (/api/views/*)',
            timestamp: new Date().toISOString()
        });
    }

    const payload = {
        ...cacheDatosGlobales.diagramas,
        nuevaSeccionViajes: cacheDatosGlobales.diagramas.nuevaSeccionViajes || {}
    };

    res.set('Cache-Control', 'public, max-age=10, must-revalidate');

    const clientEtag = req.headers['if-none-match'];
    const currentVersion = cacheDatosGlobales.ultimaActualizacion;
    if (clientEtag && (clientEtag === `"${currentVersion}"` || clientEtag === currentVersion || clientEtag.includes(currentVersion))) {
        return res.status(304).end();
    }
    if (currentVersion) {
        res.set('ETag', `"${currentVersion}"`);
    }

    return res.json({
        success: true,
        diagramas: payload,
        ut: payload.ut || [],
        vencimientosObj: payload.vencimientosObj || [],
        timestamp: cacheDatosGlobales.ultimaActualizacion
    });
});

// Estado de conexión y métricas de memoria de PostgreSQL (pg client)
app.get('/api/db/status', async (req, res) => {
    try {
        const db = require('./utils/db');
        const metrics = db.getPoolMetrics();
        let health = null;
        if (db.isConfigured()) {
            health = await db.checkHealth();
        }
        res.json({
            success: true,
            ...metrics,
            health
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Reensamblado manual o reactivo de memoria RAM desde Supabase
app.post(['/api/db/refresh', '/api/refresh'], async (req, res) => {
    try {
        const { flujoEncoladoGlobal } = require('./cache/builder');
        await flujoEncoladoGlobal(cacheDatosGlobales, io, ioDash, { forceFull: true, recargarKm: false });
        reactivityHub.emitInvalidation({ scope: 'all' });
        res.json({
            success: true,
            message: 'Memoria RAM reensamblada desde Supabase exitosamente',
            timestamp: cacheDatosGlobales.ultimaActualizacion,
            unidadesCount: cacheDatosGlobales.ut ? cacheDatosGlobales.ut.length : 0,
            choferesCount: cacheDatosGlobales.diagramas?.diagramas ? cacheDatosGlobales.diagramas.diagramas.length : 0
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Auth — Login unificado (PostgreSQL bcrypt + RPC Supabase)
app.use('/api/auth', createAuthRouter());

// Servicios, Activos y Movimientos
app.use('/api/servicios', createServiciosRouter(cacheDatosGlobales));
app.use('/api', createActivosRouter(cacheDatosGlobales, io));
app.use('/api/movimientos', createMovimientosRouter(cacheDatosGlobales, io, ioDash));

// Sincronizadores Autónomos de Particiones (Sheets -> Supabase)
app.use('/api/sync/diagramas', createDiagramasSyncRouter(cacheDatosGlobales, io, ioDash));
app.use('/api/sync/km', createKmSyncRouter(cacheDatosGlobales, io, ioDash));
app.use('/api/sync/ots', createOtsSyncRouter());
app.use(createSyncDispatcherRouter(cacheDatosGlobales, io, ioDash));

// Vistas relacionales (Supabase/PostgreSQL) y Endpoints KM
app.use('/api/views', createViewsRouter());
app.use('/api', createKmRouter(cacheDatosGlobales, io));

// EOR Sync Queue (Consumo de cola transaccional hacia Google Sheets)
try {
    const syncQueueRouter = createSyncQueueRouter();
    app.use('/api/sync/queue', syncQueueRouter);
    app.use('/uptimerobot', (req, res, next) => {
        req.url = '/uptimerobot' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
        syncQueueRouter(req, res, next);
    });
} catch (e) {
    console.warn('⚠️ No se pudo inicializar routes/syncQueue:', e.message);
}

// DASH — API ligera + Legajo bajo demanda
const dashRouter = createDashRouter(cacheDatosGlobales, io, ioDash);
app.use('/api/dash', dashRouter);
app.use('/api/chofer', (req, res, next) => {
    req.url = '/chofer' + req.url;
    dashRouter(req, res, next);
});

// Diagramas — Consultas bajo demanda, upsert y cola de sync
const diagramasRouter = createDiagramasRouter();
app.use('/api/diagramas', diagramasRouter);
app.use('/diagramas', diagramasRouter);

// Novedades, Cold Storage Bajas, Proxy, Fotos y Webhooks
app.use('/api/novedades', createNovedadesRouter(cacheDatosGlobales, io, ioDash, serviceAccountAuth, ID_SPREADSHEET_MASTER, fetchRango));
app.use('/api/bajas-cold', createBajasColdRouter());
app.use('/api/proxy', createProxyRouter(cacheDatosGlobales, io));
app.use('/api/subir-foto', createFotosRouter(cacheDatosGlobales, io));
app.use('/api/webhook', webhookRouter(cacheDatosGlobales, io, ioDash, cargarNovedades, fetchRango, ID_SPREADSHEET_MASTER));

// Planeación, Coordinación y Taller (Schema base — Hot RAM C1 + Socket.IO + ETag 304)
try {
    const { createPlaneacionRouter } = require('./planeacion/routes/planeacionRoutes');
    const { hotRamBaseService } = require('./planeacion/services/hotRamBaseService');
    app.use('/api/planeacion', createPlaneacionRouter(ioPlaneacion));
    if (require.main === module) {
        hotRamBaseService.startWeeklyColdSweepScheduler();
        hotRamBaseService
            .hydrateBoard(true)
            .then((snap) =>
                console.log(
                    `⚡ [Hot RAM Base C1] Hidratado: ${snap.activos.length} procesos activos, ${snap.holds.length} preasignados, ${snap.catalog.zones.length} zonas, ${snap.catalog.boxes.length} boxes`
                )
            )
            .catch((err) =>
                console.warn('⚠️ [Hot RAM Base C1] Hidratación inicial diferida:', err.message || err)
            );
    }
} catch (e) {
    console.error('❌ No se pudo inicializar módulo /api/planeacion:', e.message);
}

// Bot — Módulo exclusivo local
try {
    const { createBotRouter, botStaticDir } = require('./bot');
    app.use('/api/bot', createBotRouter(cacheDatosGlobales));
    app.use('/bot', express.static(botStaticDir));
    app.get('/bot', (req, res) => res.sendFile(path.join(botStaticDir, 'index.html')));
    console.log('🤖 Módulo Bot cargado correctamente (entorno local).');
} catch (_) {
    // Ignorado en producción
}

// Archivos estáticos con Cache-Control y ETag
app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: '2h',
    etag: true,
    lastModified: true
}));

app.get('/ram', (req, res) => {
    res.json({
        timestamp: new Date().toISOString(),
        ultimaActualizacion: cacheDatosGlobales.ultimaActualizacion,
        totalChoferes: cacheDatosGlobales.diagramas?.diagramas?.length || 0,
        totalUnidades: cacheDatosGlobales.ut?.length || 0,
        totalViajesEnRam: Object.keys(cacheDatosGlobales.diagramas?.nuevaSeccionViajes || {}).length
    });
});

// Middleware global de errores JSON
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err?.statusCode || err?.status) ? (err.statusCode || err.status) : 500;
    console.error('❌ [Express Error]', req.method, req.originalUrl, err?.message || err);
    res.status(status).json({
        success: false,
        error: err instanceof Error ? err.message : 'Error interno del servidor'
    });
});

// ==============================================================
// ⏱️ SCHEDULERS + ARRANQUE DEL SERVIDOR
// ==============================================================
if (require.main === module) {
    const ENABLE_RAM_CACHE_POLLING = process.env.ENABLE_RAM_CACHE_POLLING === 'true';
    if (ENABLE_RAM_CACHE_POLLING) {
        iniciarCachePolling(cacheDatosGlobales, io, ioDash);
    } else {
        console.log('⚡ [Backend] Polling de Google Sheets en RAM deshabilitado (ENABLE_RAM_CACHE_POLLING=false). Todo servido vía PostgreSQL views.');
    }

    iniciarParticionesAutoSync(cacheDatosGlobales, io, ioDash);
    iniciarReconciliadorBajas(10 * 60 * 1000);
    iniciarArchivadorNovedadesCold(24 * 60 * 60 * 1000, '15 days');
    iniciarAutomatizacionBajasCold(24 * 60 * 60 * 1000);

    const PORT = process.env.PORT || 3005;
    server.listen(PORT, () => console.log(`🚀 [Backend storage_ram_db] Servidor Node Activo en puerto ${PORT}`));
}

module.exports = {
    app,
    server,
    io,
    dominiosPermitidos,
    checkOrigin,
    corsConfig
};
