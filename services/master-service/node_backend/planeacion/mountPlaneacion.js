const {
    extractSessionFromRequest,
    verifySessionToken
} = require('./services/sessionTokenService');
const { createPlaneacionRouter } = require('./routes/planeacionRoutes');
const { hotRamBaseService } = require('./services/hotRamBaseService');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Configura el namespace autenticado /planeacion en una instancia de Socket.IO
 * con segmentación de rooms por tenant / rol / zona (costura SaaS Multi-Tenant).
 */
function attachPlaneacionSocketAuth(io) {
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
    ioPlaneacion.on('connection', (socket) => {
        const session = socket.data.session || {};
        const tenantId = typeof session.tenant_id === 'string' && session.tenant_id ? session.tenant_id : 'default';
        const rol = typeof session.rol === 'string' && session.rol ? session.rol : 'unknown';
        socket.join(`tenant:${tenantId}`);
        socket.join(`tenant:${tenantId}:rol:${rol}`);
        const zoneId = typeof socket.handshake?.auth?.zoneId === 'string' ? socket.handshake.auth.zoneId.trim() : '';
        if (UUID_REGEX.test(zoneId)) {
            socket.join(`tenant:${tenantId}:zone:${zoneId}`);
        }
    });
    return ioPlaneacion;
}

/**
 * Monta las rutas de /api/planeacion y opcionalmente hidrata Hot RAM Base C1.
 */
function mountPlaneacion(app, ioPlaneacion, options = {}) {
    const { hydrate = false } = options;
    app.use('/api/planeacion', createPlaneacionRouter(ioPlaneacion));

    if (hydrate) {
        hotRamBaseService
            .hydrateBoard(true)
            .then((snap) =>
                console.log(
                    `⚡ [Hot RAM Base C1] Hidratado: ${snap.activos.length} ubicaciones activas, ${snap.holds.length} preasignados, ${snap.catalog.zones.length} zonas, ${snap.catalog.boxes.length} boxes`
                )
            )
            .catch((err) =>
                console.warn('⚠️ [Hot RAM Base C1] Hidratación inicial diferida:', err.message || err)
            );
    }
}

module.exports = {
    attachPlaneacionSocketAuth,
    mountPlaneacion
};
