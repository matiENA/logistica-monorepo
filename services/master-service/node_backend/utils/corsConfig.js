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

function checkOrigin(origin, callback) {
    if (!origin) return callback(null, true);
    const cleanOrigin = String(origin).trim().replace(/\/+$/, '');
    if (dominiosPermitidos.includes(cleanOrigin)) {
        return callback(null, true);
    }
    if (process.env.NODE_ENV !== 'production' && LOCAL_DEV_ORIGIN_RE.test(cleanOrigin)) {
        return callback(null, true);
    }
    return callback(null, false);
}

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
        'x-origen',
        'x-taller-user-id',
        'x-coordinacion-user-id'
    ],
    exposedHeaders: ['ETag'],
    credentials: true
};

module.exports = {
    dominiosPermitidos,
    checkOrigin,
    corsConfig
};
