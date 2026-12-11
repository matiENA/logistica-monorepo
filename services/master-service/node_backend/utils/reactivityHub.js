/**
 * utils/reactivityHub.js
 * Hub de Reactividad Push Zero-Quota ("Listen on Event, Fetch from View").
 * Emite señales livianas por Server-Sent Events (GET /api/events) y Socket.IO
 * únicamente cuando existe un delta real en BD (mutación BFF o sync desde Google Sheets),
 * con costo 0 en la cuota Realtime de Supabase.
 */

const clients = new Set();
let ioMain = null;
let ioDashNs = null;
let heartbeatTimer = null;

function ensureHeartbeat() {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
        if (clients.size === 0) return;
        for (const res of clients) {
            try {
                res.write(': ping\n\n');
                if (typeof res.flush === 'function') res.flush();
            } catch (_) {
                clients.delete(res);
            }
        }
    }, 25000);
    if (heartbeatTimer.unref) heartbeatTimer.unref();
}

function attachSocketIo(io, ioDash = null) {
    ioMain = io || null;
    ioDashNs = ioDash || null;
}

function handleSseRequest(req, res) {
    ensureHeartbeat();

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
    if (typeof res.flush === 'function') res.flush();

    clients.add(res);

    const cleanup = () => {
        clients.delete(res);
    };
    req.on('close', cleanup);
    req.on('aborted', cleanup);
}

function emitInvalidation(payload = {}) {
    const event = {
        scope: payload.scope || 'all',
        choferId: payload.choferId || null,
        unidadId: payload.unidadId || null,
        mesTab: payload.mesTab || null,
        ts: Date.now(),
    };

    const frame = `event: invalidate\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of clients) {
        try {
            res.write(frame);
            if (typeof res.flush === 'function') res.flush();
        } catch (_) {
            clients.delete(res);
        }
    }

    if (ioMain) {
        try {
            ioMain.emit('eor:invalidate', event);
        } catch (_) {}
    }
    if (ioDashNs && (event.scope === 'movimientos' || event.scope === 'novedades' || event.scope === 'all')) {
        try {
            ioDashNs.emit('eor:invalidate', event);
        } catch (_) {}
    }
}

function getConnectedCount() {
    return clients.size;
}

module.exports = {
    attachSocketIo,
    handleSseRequest,
    emitInvalidation,
    getConnectedCount,
};
