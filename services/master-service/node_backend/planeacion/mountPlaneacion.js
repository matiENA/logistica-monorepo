const {
    extractSessionFromRequest,
    verifySessionToken
} = require('./services/sessionTokenService');
const { createPlaneacionRouter } = require('./routes/planeacionRoutes');
const { hotRamBaseService } = require('./services/hotRamBaseService');

/**
 * Configura el namespace autenticado /planeacion en una instancia de Socket.IO.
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
