const dns = require('node:dns');
if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first');
}

const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const express = require('express');
const compression = require('compression');
const cors = require('cors');
const http = require('node:http');
const { Server } = require('socket.io');

const { corsConfig } = require('../utils/corsConfig');
const { checkDbHealth } = require('./db');
const { attachPlaneacionSocketAuth, mountPlaneacion } = require('./mountPlaneacion');
const { assertSessionSecretConfigured } = require('./services/sessionTokenService');

if (process.env.NODE_ENV === 'production') {
    assertSessionSecretConfigured();
}

process.on('uncaughtException', (err) => {
    if (['ECONNRESET', 'EPIPE', 'ECONNABORTED'].includes(err.code)) return;
    console.error('💥 [Planeación Backend] Uncaught Exception:', err.message || err);
    if (err.stack) console.error(err.stack);
});
process.on('unhandledRejection', (reason) => {
    console.error('💥 [Planeación Backend] Unhandled Rejection:', reason);
});

const app = express();
app.set('trust proxy', 1);
app.use(compression());
app.use(cors(corsConfig));
app.options(/(.*)/, cors(corsConfig));
app.use(express.json({ limit: '2mb' }));

const server = http.createServer(app);
const io = new Server(server, {
    cors: corsConfig,
    transports: ['polling', 'websocket']
});

const ioPlaneacion = attachPlaneacionSocketAuth(io);

app.get(['/health', '/ping'], (_req, res) => res.status(200).send('OK'));

app.get('/api/health', async (_req, res) => {
    const dbHealth = await checkDbHealth();
    res.json({
        service: 'base-planeacion-backend-monorepo',
        port: parseInt(process.env.PLANEACION_PORT || '4000', 10),
        status: dbHealth.ok ? 'online' : 'degraded',
        db: dbHealth,
        timestamp: new Date().toISOString()
    });
});

mountPlaneacion(app, ioPlaneacion, { hydrate: require.main === module });

app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err?.statusCode || err?.status) ? (err.statusCode || err.status) : 500;
    console.error('❌ [Planeación Express Error]', req.method, req.originalUrl, err?.message || err);
    res.status(status).json({
        success: false,
        error: err instanceof Error ? err.message : 'Error interno del servidor'
    });
});

if (require.main === module) {
    const PLANEACION_PORT = parseInt(process.env.PLANEACION_PORT || '4000', 10);

    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.error(
                `❌ El puerto ${PLANEACION_PORT} ya está en uso. Cierra el proceso previo (ej. viejo Documents/base/backend) antes de iniciar Planeación desde logistica-monorepo.`
            );
            process.exit(1);
        }
        throw err;
    });

    server.listen(PLANEACION_PORT, () => {
        console.log(`🚀 [Planeación Backend Monorepo] Activo en http://localhost:${PLANEACION_PORT}`);
    });

    const shutdown = () => {
        io.close();
        server.close(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

module.exports = { app, server, io };
